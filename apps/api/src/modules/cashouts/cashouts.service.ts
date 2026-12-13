import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import nodemailer from 'nodemailer';
import { DataSource, EntityManager } from 'typeorm';
import { safeEqualHex, SecretBox } from '../../common/security';
import { escapeLike, pageOptions, pagedQuery } from '../../common/pagination';
import { AdminPayoutSourceDto, AdminSourceTopupDto, AuthorizeMockBankDto, BankFlowDto, CashoutOtpRequestDto, LinkMockBankDto, RecipientOtpRequestDto, SetFamilyDigitalOtpDto, SubmitCashoutDto, UpdateCashoutPolicyDto, VerifyFamilyOtpDto, VerifyRecipientOtpDto } from './cashouts.dto';

const statuses = ['PENDING_REVIEW', 'APPROVED', 'PAID', 'REJECTED', 'FAILED'];
const recipientBanks = new Set(['Vietcombank', 'BIDV', 'VietinBank', 'Techcombank', 'MB Bank', 'ACB', 'Family Bank']);
const MAX_SAFE_VND = BigInt(Number.MAX_SAFE_INTEGER);

type Policy = {
  enabled: number | boolean;
  points_per_step: number | string | null;
  vnd_per_step: number | string | null;
  min_points: number | string | null;
  max_points_per_request: number | string | null;
  max_points_per_day: number | string | null;
  version: number | string;
};

@Injectable()
export class CashoutsService {
  constructor(private readonly db: DataSource) {}

  private assertMockBankingEnabled() {
    if (process.env.NODE_ENV === 'production' && process.env.ENABLE_MOCK_BANKING !== 'true') {
      throw new ForbiddenException('Tính năng ngân hàng mô phỏng bị tắt trên môi trường vận hành.');
    }
  }

  private emailOtpHash(challengeId: string, code: string) {
    const secret = process.env.OTP_HMAC_SECRET || process.env.JWT_ACCESS_SECRET!;
    return createHmac('sha256', secret).update(`cashout-email:${challengeId}:${code}`).digest('hex');
  }

  private async sendPayoutEmail(email: string, code: string, purpose: 'RECIPIENT' | 'CASHOUT') {
    const host = process.env.SMTP_HOST;
    const from = process.env.SMTP_FROM;
    const port = Number(process.env.SMTP_PORT ?? 587);
    const username = process.env.SMTP_USER;
    const configuredPassword = process.env.SMTP_PASSWORD;
    const password = host === 'smtp.gmail.com' ? configuredPassword?.replace(/\s/g, '') : configuredPassword;
    if (!host || !from || !Number.isInteger(port) || port < 1 || port > 65535 || Boolean(username) !== Boolean(password)) {
      throw new ServiceUnavailableException('Dịch vụ gửi email chưa được cấu hình.');
    }
    const transport = nodemailer.createTransport({ host, port,
      secure: process.env.SMTP_SECURE === 'true' || port === 465,
      ...(username && password ? { auth: { user: username, pass: password } } : {}),
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
    try {
      await transport.sendMail({ from, to: email,
        subject: purpose === 'RECIPIENT' ? 'Xác nhận tài khoản nhận tiền BravoForest' : 'Xác nhận đổi điểm BravoForest',
        text: `Mã xác nhận BravoForest của bạn là ${code}. Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.` });
    } catch {
      throw new ServiceUnavailableException('Không gửi được email xác nhận. Vui lòng thử lại sau.');
    } finally { transport.close(); }
  }

  private async issueEmailChallenge(userId: string, purpose: 'RECIPIENT' | 'CASHOUT', payload: object) {
    const [user] = await this.db.query('SELECT email FROM users WHERE user_id=?', [userId]);
    if (!user?.email) throw new BadRequestException('Tài khoản chưa có email đăng ký.');
    const [recent] = await this.db.query(
      'SELECT challenge_id FROM cashout_email_challenges WHERE user_id=? AND purpose=? AND created_at>DATE_SUB(NOW(),INTERVAL 60 SECOND) LIMIT 1',
      [userId, purpose]);
    if (recent) throw new HttpException('Vui lòng đợi 60 giây trước khi gửi mã mới.', HttpStatus.TOO_MANY_REQUESTS);
    const challengeId = randomUUID();
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    await this.db.query(
      `INSERT INTO cashout_email_challenges(challenge_id,user_id,purpose,code_hash,payload_cipher,expires_at)
       VALUES(?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 10 MINUTE))`,
      [challengeId, userId, purpose, this.emailOtpHash(challengeId, code), new SecretBox().encrypt(JSON.stringify(payload))]);
    try { await this.sendPayoutEmail(user.email, code, purpose); }
    catch (error) { await this.db.query('DELETE FROM cashout_email_challenges WHERE challenge_id=?', [challengeId]); throw error; }
    const at = String(user.email).lastIndexOf('@');
    return { challengeId, expiresInSeconds: 600,
      emailHint: at > 0 ? `${String(user.email)[0]}***${String(user.email).slice(at)}` : 'email đã đăng ký' };
  }

  private async checkEmailChallenge(manager: EntityManager, userId: string, purpose: 'RECIPIENT' | 'CASHOUT',
    challengeId: string, code: string, consume: boolean) {
    const [challenge] = await manager.query(
      `SELECT code_hash,payload_cipher,attempts,used_at,(expires_at <= NOW()) AS expired FROM cashout_email_challenges
       WHERE challenge_id=? AND user_id=? AND purpose=? FOR UPDATE`, [challengeId, userId, purpose]);
    if (!challenge || challenge.used_at || Number(challenge.expired) === 1 || Number(challenge.attempts) >= 5) return null;
    if (!safeEqualHex(String(challenge.code_hash ?? ''), this.emailOtpHash(challengeId, code))) {
      await manager.query('UPDATE cashout_email_challenges SET attempts=attempts+1 WHERE challenge_id=?', [challengeId]);
      return null;
    }
    if (consume) await manager.query('UPDATE cashout_email_challenges SET used_at=NOW() WHERE challenge_id=?', [challengeId]);
    return JSON.parse(new SecretBox().decrypt(challenge.payload_cipher));
  }

  async sendRecipientOtp(userId: string, dto: RecipientOtpRequestDto) {
    if (!recipientBanks.has(dto.bankName.trim()) || !dto.accountHolderName.trim()) {
      throw new BadRequestException('Thông tin ngân hàng nhận tiền chưa hợp lệ.');
    }
    if (dto.bankName.trim() === 'Family Bank') {
      const [identity] = await this.db.query(
        `SELECT bank_identity_id,account_holder_name FROM mock_bank_identities
         WHERE bank_name='Family Bank' AND account_number=?`, [dto.accountNumber.trim()]);
      if (!identity || String(identity.account_holder_name).trim().toUpperCase() !== dto.accountHolderName.trim().toUpperCase()) {
        throw new BadRequestException('Số tài khoản hoặc tên chủ tài khoản Family Bank không đúng.');
      }
      const [source] = await this.db.query('SELECT source_account_id FROM admin_payout_source WHERE bank_identity_id=?', [identity.bank_identity_id]);
      if (source) throw new BadRequestException('Tài khoản nguồn của admin không thể dùng làm tài khoản nhận tiền.');
      const [otherLink] = await this.db.query(
        'SELECT user_id,active,balance_vnd FROM mock_bank_accounts WHERE bank_identity_id=? LIMIT 1',
        [identity.bank_identity_id],
      );
      if (otherLink && String(otherLink.user_id) !== userId && (Number(otherLink.active) === 1 || BigInt(otherLink.balance_vnd ?? 0) > 0n)) {
        throw new ConflictException('Tài khoản Family Bank đã liên kết với khách hàng khác.');
      }
    }
    return this.issueEmailChallenge(userId, 'RECIPIENT', {
      bankName: dto.bankName.trim(), accountNumber: dto.accountNumber.trim(), accountHolderName: dto.accountHolderName.trim() });
  }

  async verifyRecipientOtp(userId: string, dto: VerifyRecipientOtpDto) {
    const result = await this.db.transaction(async (manager) => {
      const payload = await this.checkEmailChallenge(manager, userId, 'RECIPIENT', dto.challengeId, dto.emailOtp, true);
      if (!payload) return false;
      const [user] = await manager.query('SELECT user_id FROM users WHERE user_id=? FOR UPDATE', [userId]);
      if (!user) return false;
      const [current] = await manager.query('SELECT bank_account_id,bank_name,recipient_cipher FROM mock_bank_accounts WHERE user_id=? AND active=1 FOR UPDATE', [userId]);
      const recipient = { accountHolderName: payload.accountHolderName, accountNumber: payload.accountNumber };
      if (!payload.bankName || !/^\d{6,34}$/.test(payload.accountNumber) || !payload.accountHolderName) return false;
      let bankIdentityId: number | null = null;
      if (payload.bankName === 'Family Bank') {
        const [identity] = await manager.query(
          `SELECT bank_identity_id,account_holder_name FROM mock_bank_identities
           WHERE bank_name='Family Bank' AND account_number=? FOR UPDATE`, [recipient.accountNumber]);
        if (!identity || String(identity.account_holder_name).trim().toUpperCase() !== recipient.accountHolderName.trim().toUpperCase()) {
          throw new BadRequestException('Số tài khoản hoặc tên chủ tài khoản Family Bank không đúng.');
        }
        const [source] = await manager.query('SELECT source_account_id FROM admin_payout_source WHERE bank_identity_id=?', [identity.bank_identity_id]);
        if (source) throw new BadRequestException('Tài khoản nguồn của admin không thể dùng làm tài khoản nhận tiền.');
        bankIdentityId = Number(identity.bank_identity_id);
        const [otherLink] = await manager.query(
          'SELECT bank_account_id,user_id,active,balance_vnd FROM mock_bank_accounts WHERE bank_identity_id=? FOR UPDATE',
          [bankIdentityId],
        );
        if (otherLink && String(otherLink.user_id) !== userId) {
          if (Number(otherLink.active) === 1 || BigInt(otherLink.balance_vnd ?? 0) > 0n) {
            throw new ConflictException('Tài khoản Family Bank đã liên kết với khách hàng khác.');
          }
          // Detach zero-balance inactive historical row so uq_mba_identity does not throw ER_DUP_ENTRY
          await manager.query('UPDATE mock_bank_accounts SET bank_identity_id=NULL WHERE bank_account_id=?', [otherLink.bank_account_id]);
        }
      }
      if (current) {
        const previous = JSON.parse(new SecretBox().decrypt(current.recipient_cipher));
        if (current.bank_name === payload.bankName && previous.accountNumber === recipient.accountNumber &&
          previous.accountHolderName === recipient.accountHolderName) return true;
        await manager.query('UPDATE mock_bank_accounts SET active=0 WHERE bank_account_id=?', [current.bank_account_id]);
      }
      const [previousLink] = bankIdentityId ? await manager.query(
        'SELECT bank_account_id FROM mock_bank_accounts WHERE user_id=? AND bank_identity_id=? FOR UPDATE', [userId, bankIdentityId]) : [];
      if (previousLink) {
        await manager.query(
          `UPDATE mock_bank_accounts SET active=1,verification_method='EMAIL',recipient_cipher=?,account_last4=? WHERE bank_account_id=?`,
          [new SecretBox().encrypt(JSON.stringify(recipient)), recipient.accountNumber.slice(-4), previousLink.bank_account_id],
        );
      } else {
        await manager.query(
          `INSERT INTO mock_bank_accounts(user_id,active,bank_identity_id,verification_method,bank_name,recipient_cipher,account_last4)
           VALUES(?,1,?,'EMAIL',?,?,?)`, [userId, bankIdentityId, payload.bankName,
            new SecretBox().encrypt(JSON.stringify(recipient)), recipient.accountNumber.slice(-4)]);
      }
      await this.audit(manager, userId, 'VERIFY_PAYOUT_RECIPIENT', 'MOCK_BANK_ACCOUNT', userId, { bankName: payload.bankName, accountLast4: recipient.accountNumber.slice(-4) });
      return true;
    });
    if (!result) throw new BadRequestException('Mã email không đúng, đã hết hạn hoặc vượt số lần thử.');
    return this.mockBankAccount(userId);
  }

  async sendCashoutOtp(userId: string, dto: CashoutOtpRequestDto) {
    await this.confirmPassword(userId, dto.currentPassword);
    const [account] = await this.db.query('SELECT bank_account_id,verification_method FROM mock_bank_accounts WHERE bank_account_id=? AND user_id=? AND active=1',
      [dto.bankAccountId, userId]);
    if (!account || account.verification_method !== 'EMAIL') throw new BadRequestException('Tài khoản nhận tiền chưa được xác thực bằng email.');
    const policy = await this.policyRow();
    if (!policy || Number(policy.enabled) !== 1 || Number(policy.version) !== dto.policyVersion) {
      throw new ConflictException('Chính sách đổi điểm đã thay đổi. Vui lòng tải lại trang.');
    }
    const step = Number(policy.points_per_step);
    const minimum = Number(policy.min_points);
    const maximum = Number(policy.max_points_per_request);
    const dailyMaximum = Number(policy.max_points_per_day);
    if (dto.points < minimum || dto.points > maximum || dto.points % step !== 0) {
      throw new BadRequestException(`Số điểm phải từ ${minimum.toLocaleString('vi-VN')} đến ${maximum.toLocaleString('vi-VN')} và là bội số của ${step.toLocaleString('vi-VN')}.`);
    }
    const [wallet] = await this.db.query('SELECT wallet_id,status FROM wallets WHERE user_id=?', [userId]);
    if (!wallet || wallet.status !== 'ACTIVE') throw new ConflictException('Ví điểm hiện không thể giao dịch.');
    const [{ balance }] = await this.db.query('SELECT COALESCE(SUM(points),0) balance FROM wallet_transactions WHERE wallet_id=?', [wallet.wallet_id]);
    if (Number(balance) < dto.points) throw new BadRequestException('Số dư điểm không đủ.');
    const [{ usedToday }] = await this.db.query(
      `SELECT COALESCE(SUM(points),0) usedToday FROM cashout_requests
       WHERE user_id=? AND status IN ('PENDING_REVIEW','APPROVED','PAID')
         AND created_at>=CURDATE() AND created_at<CURDATE()+INTERVAL 1 DAY`,
      [userId],
    );
    if (Number(usedToday) + dto.points > dailyMaximum) throw new ConflictException('Bạn đã đạt hạn mức đổi điểm trong ngày.');
    return this.issueEmailChallenge(userId, 'CASHOUT', { bankAccountId: dto.bankAccountId,
      points: dto.points, policyVersion: dto.policyVersion, idempotencyKey: dto.idempotencyKey });
  }

  private async confirmPassword(userId: string, password: string) {
    const [user] = await this.db.query('SELECT password_hash FROM users WHERE user_id=?', [userId]);
    if (!user || !(await compare(password, user.password_hash))) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
    }
  }

  private async bankIdentity(dto: AuthorizeMockBankDto) {
    const [identity] = await this.db.query(
      `SELECT bank_identity_id,login,password_hash,digital_otp_hash,bank_name,account_holder_name,account_number
       FROM mock_bank_identities WHERE login=?`, [dto.login.trim().toLowerCase()],
    );
    if (!identity || !(await compare(dto.password, identity.password_hash))) {
      throw new BadRequestException('Thông tin đăng nhập ngân hàng không chính xác.');
    }
    return identity;
  }

  async createBankFlow(userId: string, dto: BankFlowDto) {
    this.assertMockBankingEnabled();
    if (dto.purpose === 'TRANSFER') {
      if (!dto.points || !dto.policyVersion || !dto.idempotencyKey || !dto.currentPassword) throw new BadRequestException('Thiếu thông tin lần đổi điểm.');
      await this.confirmPassword(userId, dto.currentPassword);
      const [account] = await this.db.query(
        `SELECT a.bank_account_id FROM mock_bank_accounts a JOIN mock_bank_identities i
         ON i.bank_identity_id=a.bank_identity_id WHERE a.bank_account_id=? AND a.user_id=? AND a.active=1 AND i.bank_name='Family Bank'`,
        [dto.bankAccountId ?? 0, userId],
      );
      if (!account) throw new BadRequestException('Tài khoản Family Bank chưa liên kết.');
    }
    const flowSecret = process.env.BANK_FLOW_SECRET || process.env.JWT_ACCESS_SECRET!;
    const payload = Buffer.from(JSON.stringify({ userId, purpose: dto.purpose,
      bankAccountId: dto.purpose === 'TRANSFER' ? dto.bankAccountId : null,
      points: dto.purpose === 'TRANSFER' ? dto.points : null,
      policyVersion: dto.purpose === 'TRANSFER' ? dto.policyVersion : null,
      idempotencyKey: dto.purpose === 'TRANSFER' ? dto.idempotencyKey : null,
      expires: Date.now() + 15 * 60_000, nonce: randomUUID() })).toString('base64url');
    const signature = createHmac('sha256', flowSecret).update(payload).digest('base64url');
    return { flowToken: `${payload}.${signature}` };
  }

  private verifyBankFlow(token: string) {
    const [payload, signature] = token.split('.');
    if (!payload || !signature) throw new BadRequestException('Phiên xác thực ngân hàng không hợp lệ.');
    const flowSecret = process.env.BANK_FLOW_SECRET || process.env.JWT_ACCESS_SECRET!;
    const expected = createHmac('sha256', flowSecret).update(payload).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new BadRequestException('Phiên xác thực ngân hàng không hợp lệ.');
    let flow: { userId: string; purpose: 'LINK' | 'TRANSFER'; bankAccountId: number | null; points: number | null; policyVersion: number | null; idempotencyKey: string | null; expires: number };
    try { flow = JSON.parse(Buffer.from(payload, 'base64url').toString()); }
    catch { throw new BadRequestException('Phiên xác thực ngân hàng không hợp lệ.'); }
    if (!['LINK', 'TRANSFER'].includes(flow.purpose) || !flow.userId || flow.expires < Date.now()) {
      throw new BadRequestException('Phiên xác thực ngân hàng đã hết hạn.');
    }
    return flow;
  }

  async authorizeMockBank(dto: AuthorizeMockBankDto) {
    this.assertMockBankingEnabled();
    const identity = await this.bankIdentity(dto);
    if (identity.bank_name === 'Family Bank') throw new BadRequestException('Family Bank yêu cầu xác thực Digital OTP.');
    return this.issueBankApproval(identity);
  }

  async startFamilyBankLogin(dto: AuthorizeMockBankDto) {
    this.assertMockBankingEnabled();
    const identity = await this.bankIdentity(dto);
    if (identity.bank_name !== 'Family Bank') throw new BadRequestException('Tài khoản không thuộc Family Bank.');
    if (!dto.flowToken) return { directLogin: true, ...(await this.bankOverview(identity)) };
    if (!identity.digital_otp_hash) throw new BadRequestException('Bạn cần đăng nhập Family Bank trực tiếp để đặt mã Digital OTP trước.');
    const flow = this.verifyBankFlow(dto.flowToken);
    if (flow.purpose === 'TRANSFER') {
      const [linked] = await this.db.query(
        `SELECT bank_account_id FROM mock_bank_accounts WHERE bank_account_id=? AND user_id=? AND bank_identity_id=? AND active=1`,
        [flow.bankAccountId, flow.userId, identity.bank_identity_id],
      );
      if (!linked) throw new BadRequestException('Tài khoản ngân hàng không khớp yêu cầu đổi điểm.');
    }
    const challengeId = randomUUID();
    const codeHash = createHash('sha256').update(randomUUID()).digest('hex');
    await this.db.query(
      `INSERT INTO family_bank_otp_challenges(challenge_id,bank_identity_id,code_hash,purpose,user_id,bank_account_id,points,policy_version,expires_at)
       VALUES(?,?,?,?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 5 MINUTE))`,
      [challengeId, identity.bank_identity_id, codeHash, flow.purpose, flow.userId, flow.bankAccountId, flow.points, flow.policyVersion],
    );
    return { challengeId, expiresInSeconds: 300, points: flow.points };
  }

  async verifyFamilyBankOtp(dto: VerifyFamilyOtpDto) {
    this.assertMockBankingEnabled();
    const result = await this.db.transaction(async (manager) => {
      const [challenge] = await manager.query(
        `SELECT c.bank_identity_id,i.digital_otp_hash,c.purpose,c.user_id,c.bank_account_id,c.points,c.policy_version,c.attempts,(c.expires_at <= NOW()) AS expired,c.used_at
         FROM family_bank_otp_challenges c JOIN mock_bank_identities i ON i.bank_identity_id=c.bank_identity_id
         WHERE c.challenge_id=? FOR UPDATE`, [dto.challengeId],
      );
      if (!challenge || challenge.used_at || Number(challenge.expired) === 1 || Number(challenge.attempts) >= 5) {
        return { ok: false } as const;
      }
      if (!challenge.digital_otp_hash || !(await compare(dto.digitalOtp, challenge.digital_otp_hash))) {
        await manager.query('UPDATE family_bank_otp_challenges SET attempts=attempts+1 WHERE challenge_id=?', [dto.challengeId]);
        return { ok: false } as const;
      }
      await manager.query('UPDATE family_bank_otp_challenges SET used_at=NOW() WHERE challenge_id=?', [dto.challengeId]);
      return { ok: true, identityId: challenge.bank_identity_id, purpose: challenge.purpose,
        userId: String(challenge.user_id), bankAccountId: challenge.bank_account_id,
        points: challenge.points, policyVersion: challenge.policy_version } as const;
    });
    if (!result.ok) throw new BadRequestException('Digital OTP không đúng, đã hết hạn hoặc vượt số lần thử.');
    const [identity] = await this.db.query(
      `SELECT bank_identity_id,bank_name,account_holder_name,account_number FROM mock_bank_identities
       WHERE bank_identity_id=?`, [result.identityId],
    );
    return this.issueBankApproval(identity, result.purpose, result.userId, result.bankAccountId, result.points, result.policyVersion);
  }

  private async bankOverview(identity: any) {
    const [source] = await this.db.query(
      'SELECT balance_vnd FROM admin_payout_source WHERE bank_identity_id=?', [identity.bank_identity_id]);
    const linkedRows = await this.db.query(
      'SELECT balance_vnd,bank_account_id FROM mock_bank_accounts WHERE bank_identity_id=? ORDER BY active DESC, bank_account_id DESC',
      [identity.bank_identity_id],
    );
    const totalLinkedBalance = linkedRows.reduce((acc: bigint, row: any) => acc + BigInt(row.balance_vnd ?? 0), 0n);
    const transfers = source ? await this.db.query(
      `SELECT COALESCE(transfer_reference, CONCAT('TOPUP-', ledger_id)) AS transfer_reference,amount_vnd,created_at FROM admin_payout_ledger
       ORDER BY ledger_id DESC LIMIT 20`) : linkedRows.length > 0 ? await this.db.query(
      `SELECT t.transfer_reference,t.amount_vnd,t.created_at FROM mock_bank_transfers t
       JOIN mock_bank_accounts a ON a.bank_account_id=t.bank_account_id
       WHERE a.bank_identity_id=? ORDER BY t.transfer_id DESC LIMIT 20`, [identity.bank_identity_id],
    ) : [];
    return { bankName: identity.bank_name, accountHolderName: identity.account_holder_name,
      accountNumber: identity.account_number, balanceVnd: String(source?.balance_vnd ?? totalLinkedBalance.toString()),
      digitalOtpConfigured: Boolean(identity.digital_otp_hash), transfers };
  }

  async setFamilyDigitalOtp(dto: SetFamilyDigitalOtpDto) {
    this.assertMockBankingEnabled();
    const identity = await this.bankIdentity(dto);
    if (identity.bank_name !== 'Family Bank') throw new BadRequestException('Tài khoản không thuộc Family Bank.');
    if (identity.digital_otp_hash) {
      if (!dto.currentDigitalOtp || !(await compare(dto.currentDigitalOtp, identity.digital_otp_hash))) {
        throw new BadRequestException('Vui lòng nhập đúng mã Digital OTP hiện tại trước khi đổi mã mới.');
      }
    }
    await this.db.query('UPDATE mock_bank_identities SET digital_otp_hash=? WHERE bank_identity_id=?',
      [await hash(dto.newDigitalOtp, 12), identity.bank_identity_id]);
    return { digitalOtpConfigured: true };
  }

  private async issueBankApproval(identity: any, purpose: 'LINK' | 'TRANSFER' = 'LINK', userId: string | null = null,
    bankAccountId: number | null = null, points: number | null = null, policyVersion: number | null = null) {
    const approvalCode = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const codeHash = createHash('sha256').update(`${identity.bank_identity_id}:${approvalCode}`).digest('hex');
    await this.db.transaction(async (manager) => {
      await manager.query('UPDATE mock_bank_authorizations SET used_at=NOW() WHERE bank_identity_id=? AND used_at IS NULL', [identity.bank_identity_id]);
      await manager.query(
        `INSERT INTO mock_bank_authorizations(bank_identity_id,code_hash,purpose,user_id,bank_account_id,points,policy_version,expires_at)
         VALUES(?,?,?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 10 MINUTE))`,
        [identity.bank_identity_id, codeHash, purpose, userId, bankAccountId, points, policyVersion],
      );
    });
    return { ...(await this.bankOverview(identity)), approvalCode, purpose, expiresInSeconds: 600 };
  }

  async mockBankAccount(userId: string) {
    const [account] = await this.db.query(
      `SELECT bank_account_id,bank_name,recipient_cipher,account_last4,balance_vnd,bank_identity_id,verification_method
       FROM mock_bank_accounts WHERE user_id=? AND active=1`, [userId],
    );
    let accountHolderName: string | undefined;
    let accountNumber: string | undefined;
    if (account) {
      try {
        const recipient = JSON.parse(new SecretBox().decrypt(account.recipient_cipher));
        accountHolderName = recipient.accountHolderName;
        accountNumber = recipient.accountNumber;
      }
      catch { throw new ConflictException('Không thể giải mã thông tin tài khoản giả lập.'); }
    }
    return account ? {
      linked: true,
      bankAccountId: Number(account.bank_account_id), bankName: account.bank_name,
      accountHolderName, accountNumber, accountLast4: account.account_last4,
      verificationMethod: account.verification_method,
      balanceVnd: String(account.balance_vnd),
    } : { linked: false };
  }

  mockBankTransfers(userId: string) {
    return this.db.query(
      `SELECT t.transfer_reference,t.cashout_id,t.amount_vnd,t.created_at
       FROM mock_bank_transfers t JOIN mock_bank_accounts a ON a.bank_account_id=t.bank_account_id
       WHERE a.user_id=? ORDER BY t.created_at DESC,t.transfer_id DESC LIMIT 50`, [userId],
    );
  }

  async linkMockBank(userId: string, dto: LinkMockBankDto) {
    await this.confirmPassword(userId, dto.currentPassword);
    const accountNumber = dto.accountNumber.trim();
    if (!/^\d{6,34}$/.test(accountNumber)) throw new BadRequestException('Số tài khoản chưa hợp lệ.');
    await this.db.transaction(async (manager) => {
      const [identity] = await manager.query(
        'SELECT bank_identity_id,bank_name,account_holder_name FROM mock_bank_identities WHERE account_number=? FOR UPDATE',
        [accountNumber],
      );
      if (!identity) throw new BadRequestException('Ngân hàng giả lập không tìm thấy tài khoản.');
      if (identity.bank_name === 'Family Bank') throw new BadRequestException('Hãy liên kết Family Bank bằng số tài khoản, tên chủ tài khoản và OTP email.');
      const [authorization] = await manager.query(
        `SELECT authorization_id,code_hash FROM mock_bank_authorizations
         WHERE bank_identity_id=? AND purpose='LINK' AND (user_id=? OR user_id IS NULL)
           AND used_at IS NULL AND expires_at>NOW()
         ORDER BY authorization_id DESC LIMIT 1 FOR UPDATE`, [identity.bank_identity_id, userId],
      );
      const candidateHex = createHash('sha256').update(`${identity.bank_identity_id}:${dto.approvalCode}`).digest('hex');
      if (!authorization || !safeEqualHex(candidateHex, String(authorization.code_hash ?? ''))) {
        throw new BadRequestException('Mã xác nhận ngân hàng không đúng hoặc đã hết hạn.');
      }
      const [otherLink] = await manager.query(
        'SELECT user_id FROM mock_bank_accounts WHERE bank_identity_id=? FOR UPDATE', [identity.bank_identity_id],
      );
      if (otherLink && String(otherLink.user_id) !== userId) throw new ConflictException('Tài khoản ngân hàng đã liên kết với khách hàng khác.');
      const [existing] = await manager.query(
        'SELECT bank_account_id,balance_vnd,recipient_cipher FROM mock_bank_accounts WHERE user_id=? AND active=1 FOR UPDATE', [userId],
      );
      if (existing && BigInt(existing.balance_vnd) > 0n) {
        let previousAccountNumber: string | undefined;
        try { previousAccountNumber = JSON.parse(new SecretBox().decrypt(existing.recipient_cipher)).accountNumber; }
        catch { throw new ConflictException('Không thể xác minh tài khoản đã liên kết.'); }
        if (previousAccountNumber !== accountNumber) {
          throw new ConflictException('Tài khoản giả lập đã có số dư; không thể thay đổi nơi nhận tiền.');
        }
      }
      if (existing) {
        await manager.query(
          `UPDATE mock_bank_accounts SET bank_identity_id=?,bank_name=?,recipient_cipher=?,account_last4=?
           WHERE bank_account_id=?`, [identity.bank_identity_id, identity.bank_name,
            new SecretBox().encrypt(JSON.stringify({ accountHolderName: identity.account_holder_name, accountNumber })),
            accountNumber.slice(-4), existing.bank_account_id],
        );
      } else {
        await manager.query(
          `INSERT INTO mock_bank_accounts(user_id,bank_identity_id,bank_name,recipient_cipher,account_last4)
           VALUES(?,?,?,?,?)`, [userId, identity.bank_identity_id, identity.bank_name,
            new SecretBox().encrypt(JSON.stringify({ accountHolderName: identity.account_holder_name, accountNumber })),
            accountNumber.slice(-4)],
        );
      }
      await manager.query('UPDATE mock_bank_authorizations SET used_at=NOW() WHERE authorization_id=?', [authorization.authorization_id]);
      await this.audit(manager, userId, 'LINK_MOCK_BANK', 'MOCK_BANK_ACCOUNT', existing?.bank_account_id ?? userId);
    });
    return this.mockBankAccount(userId);
  }

  private async policyRow(manager?: EntityManager, lock = false): Promise<Policy | undefined> {
    const [row] = await (manager ?? this.db).query(
      `SELECT * FROM cashout_policy WHERE policy_id=1${lock ? ' FOR UPDATE' : ''}`,
    );
    return row;
  }

  private policyDto(row?: Policy) {
    if (!row) return { enabled: false, configured: false };
    const configured = [row.points_per_step, row.vnd_per_step, row.min_points, row.max_points_per_request, row.max_points_per_day]
      .every((value) => value !== null && Number(value) > 0);
    return {
      enabled: Number(row.enabled) === 1,
      configured,
      pointsPerStep: row.points_per_step === null ? null : Number(row.points_per_step),
      vndPerStep: row.vnd_per_step === null ? null : Number(row.vnd_per_step),
      minPoints: row.min_points === null ? null : Number(row.min_points),
      maxPointsPerRequest: row.max_points_per_request === null ? null : Number(row.max_points_per_request),
      maxPointsPerDay: row.max_points_per_day === null ? null : Number(row.max_points_per_day),
      version: Number(row.version),
    };
  }

  customerPolicy() {
    return this.policyRow().then((row) => this.policyDto(row));
  }

  adminPolicy() {
    return this.policyRow().then((row) => this.policyDto(row));
  }

  async updatePolicy(dto: UpdateCashoutPolicyDto, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const current = await this.policyRow(manager, true);
      if (!current) throw new NotFoundException('Cash-out policy is not installed. Apply the cash-out database migration first.');
      const value = (incoming: number | null | undefined, stored: number | string | null) =>
        incoming === undefined ? (stored === null ? null : Number(stored)) : incoming;
      const next = {
        enabled: dto.enabled,
        pointsPerStep: value(dto.pointsPerStep, current.points_per_step),
        vndPerStep: value(dto.vndPerStep, current.vnd_per_step),
        minPoints: value(dto.minPoints, current.min_points),
        maxPointsPerRequest: value(dto.maxPointsPerRequest, current.max_points_per_request),
        maxPointsPerDay: value(dto.maxPointsPerDay, current.max_points_per_day),
      };

      const values = [next.pointsPerStep, next.vndPerStep, next.minPoints, next.maxPointsPerRequest, next.maxPointsPerDay];
      const configured = values.every((entry) => entry !== null && Number.isSafeInteger(entry) && Number(entry) > 0);
      if (next.enabled && !configured) throw new BadRequestException('Complete every conversion and limit field before enabling cash-outs');
      if (configured) {
        const step = Number(next.pointsPerStep);
        const minimum = Number(next.minPoints);
        const maximum = Number(next.maxPointsPerRequest);
        const daily = Number(next.maxPointsPerDay);
        if (minimum % step !== 0 || maximum % step !== 0 || daily % step !== 0) {
          throw new BadRequestException('Minimum and maximum point limits must be multiples of the conversion step');
        }
        if (maximum < minimum || daily < maximum) {
          throw new BadRequestException('Daily limit must be at least the per-request limit, and the latter must be at least the minimum');
        }
        const maxPayout = (BigInt(daily) / BigInt(step)) * BigInt(next.vndPerStep as number);
        if (maxPayout > MAX_SAFE_VND) throw new BadRequestException('The configured daily payout exceeds the supported amount');
      }

      await manager.query(
        `UPDATE cashout_policy SET enabled=?,points_per_step=?,vnd_per_step=?,min_points=?,
          max_points_per_request=?,max_points_per_day=?,version=version+1,updated_by=?,updated_at=NOW()
         WHERE policy_id=1`,
        [next.enabled ? 1 : 0, next.pointsPerStep, next.vndPerStep, next.minPoints,
          next.maxPointsPerRequest, next.maxPointsPerDay, actorId],
      );
      await this.audit(manager, actorId, 'UPDATE_CASHOUT_POLICY', 'CASHOUT_POLICY', 1, next, ip);
      return { ok: true, ...next, version: Number(current.version) + 1 };
    });
  }

  customerList(userId: string, page = '1', pageSize = '10') {
    const paging = pageOptions(page, pageSize);
    return pagedQuery(
      this.db,
      `SELECT cashout_id,points,amount_vnd,status,bank_name,account_last4,transfer_reference,
              decision_reason,created_at,reviewed_at,paid_at
       FROM cashout_requests WHERE user_id=? ORDER BY created_at DESC,cashout_id DESC`,
      'SELECT COUNT(*) total FROM cashout_requests WHERE user_id=?',
      [userId],
      paging,
    );
  }

  async submit(userId: string, dto: SubmitCashoutDto) {
    const [prior] = await this.db.query(
      'SELECT cashout_id,user_id,bank_account_id,points,policy_version,amount_vnd,status FROM cashout_requests WHERE idempotency_key=?',
      [dto.idempotencyKey]);
    if (prior) {
      if (String(prior.user_id) !== userId || Number(prior.points) !== dto.points ||
        Number(prior.policy_version) !== dto.policyVersion ||
        (prior.bank_account_id !== null && Number(prior.bank_account_id) !== dto.bankAccountId)) {
        throw new ConflictException('Khóa giao dịch đã được sử dụng cho yêu cầu khác.');
      }
      return { cashoutId: String(prior.cashout_id), points: Number(prior.points), amountVnd: String(prior.amount_vnd),
        status: prior.status, idempotent: true };
    }
    if (dto.flowToken) {
      const flow = this.verifyBankFlow(dto.flowToken);
      if (flow.userId !== userId || flow.purpose !== 'TRANSFER' || Number(flow.bankAccountId) !== dto.bankAccountId ||
        Number(flow.points) !== dto.points || Number(flow.policyVersion) !== dto.policyVersion || flow.idempotencyKey !== dto.idempotencyKey) {
        throw new BadRequestException('Phiên xác thực ngân hàng không khớp yêu cầu đổi điểm.');
      }
    } else {
      if (!dto.currentPassword) throw new BadRequestException('Vui lòng nhập mật khẩu hiện tại.');
      await this.confirmPassword(userId, dto.currentPassword);
    }

    try {
      const txResult = await this.db.transaction(async (manager) => {
      const [existing] = await manager.query(
        `SELECT cashout_id,user_id,bank_account_id,points,policy_version,amount_vnd,status FROM cashout_requests
         WHERE idempotency_key=? FOR UPDATE`,
        [dto.idempotencyKey],
      );
      if (existing) {
        if (String(existing.user_id) !== userId || Number(existing.points) !== dto.points ||
          Number(existing.policy_version) !== dto.policyVersion ||
          (existing.bank_account_id !== null && Number(existing.bank_account_id) !== dto.bankAccountId)) {
          throw new ConflictException('Khóa giao dịch đã được sử dụng cho yêu cầu khác.');
        }
        return { cashoutId: String(existing.cashout_id), points: Number(existing.points), amountVnd: String(existing.amount_vnd), status: existing.status, idempotent: true };
      }

      const policy = await this.policyRow(manager, true);
      if (!policy || Number(policy.enabled) !== 1) throw new ConflictException('Tính năng đổi tiền đang tạm dừng.');
      if (!this.policyDto(policy).configured) throw new ConflictException('Chính sách đổi tiền chưa được cấu hình đầy đủ.');
      if (dto.policyVersion !== Number(policy.version)) throw new ConflictException('Chính sách vừa thay đổi. Vui lòng tải lại trang và kiểm tra tỷ giá mới.');
      const step = Number(policy.points_per_step);
      const vndStep = Number(policy.vnd_per_step);
      const minimum = Number(policy.min_points);
      const maximum = Number(policy.max_points_per_request);
      const dailyMaximum = Number(policy.max_points_per_day);
      if (dto.points < minimum || dto.points > maximum || dto.points % step !== 0) {
        throw new BadRequestException(`Số điểm phải từ ${minimum.toLocaleString('vi-VN')} đến ${maximum.toLocaleString('vi-VN')} và là bội số của ${step.toLocaleString('vi-VN')}.`);
      }

      const [wallet] = await manager.query('SELECT wallet_id,status FROM wallets WHERE user_id=? FOR UPDATE', [userId]);
      if (!wallet || wallet.status !== 'ACTIVE') throw new ConflictException('Ví điểm hiện không thể giao dịch.');
      const [linkedAccount] = await manager.query(
        `SELECT bank_account_id,bank_identity_id,verification_method,bank_name,recipient_cipher,account_last4 FROM mock_bank_accounts
         WHERE bank_account_id=? AND user_id=? AND active=1 FOR UPDATE`, [dto.bankAccountId, userId],
      );
      if (!linkedAccount) throw new NotFoundException('Tài khoản ngân hàng chưa được xác thực và liên kết.');
      if (linkedAccount.bank_name === 'Family Bank') {
        const [identity] = linkedAccount.bank_identity_id ? await manager.query(
          `SELECT bank_name,account_holder_name,account_number FROM mock_bank_identities
           WHERE bank_identity_id=? FOR UPDATE`, [linkedAccount.bank_identity_id]) : [];
        const recipient = JSON.parse(new SecretBox().decrypt(linkedAccount.recipient_cipher));
        if (!identity || identity.bank_name !== 'Family Bank' ||
          String(identity.account_number) !== String(recipient.accountNumber) ||
          String(identity.account_holder_name).trim().toUpperCase() !== String(recipient.accountHolderName).trim().toUpperCase()) {
          throw new BadRequestException('Thông tin tài khoản Family Bank nhận tiền không còn hợp lệ.');
        }
      }
      if ((linkedAccount.verification_method !== 'BANK' || linkedAccount.bank_name !== 'Family Bank') && dto.flowToken) {
        throw new BadRequestException('Phiên xác thực này chỉ dùng cho Family Bank.');
      }
      if (linkedAccount.verification_method === 'BANK' && linkedAccount.bank_identity_id && linkedAccount.bank_name === 'Family Bank') {
        if (!dto.flowToken) throw new BadRequestException('Thiếu phiên xác thực Family Bank.');
        if (!dto.transferApprovalCode) throw new BadRequestException('Family Bank cần Digital OTP cho lần đổi điểm này.');
        const [authorization] = await manager.query(
          `SELECT authorization_id,code_hash FROM mock_bank_authorizations
           WHERE bank_identity_id=? AND purpose='TRANSFER' AND user_id=? AND bank_account_id=?
             AND points=? AND policy_version=?
             AND used_at IS NULL AND expires_at>NOW() ORDER BY authorization_id DESC LIMIT 1 FOR UPDATE`,
          [linkedAccount.bank_identity_id, userId, dto.bankAccountId, dto.points, dto.policyVersion],
        );
        const candidateHex = createHash('sha256').update(`${linkedAccount.bank_identity_id}:${dto.transferApprovalCode}`).digest('hex');
        if (!authorization || !safeEqualHex(candidateHex, String(authorization.code_hash ?? ''))) {
          throw new BadRequestException('Xác thực chuyển tiền của Family Bank không đúng hoặc đã hết hạn.');
        }
        await manager.query('UPDATE mock_bank_authorizations SET used_at=NOW() WHERE authorization_id=?', [authorization.authorization_id]);
      }
      if (linkedAccount.verification_method === 'EMAIL') {
        if (!dto.emailChallengeId || !dto.emailOtp) throw new BadRequestException('Vui lòng xác nhận mã OTP gửi đến email đăng ký.');
        const payload = await this.checkEmailChallenge(manager, userId, 'CASHOUT', dto.emailChallengeId, dto.emailOtp, true);
        if (!payload || payload.bankAccountId !== dto.bankAccountId || payload.points !== dto.points ||
          payload.policyVersion !== dto.policyVersion || payload.idempotencyKey !== dto.idempotencyKey) {
          return { invalidEmailOtp: true } as const;
        }
      }
      const bankName = linkedAccount.bank_name;
      const recipientCipher = linkedAccount.recipient_cipher;
      const accountLast4 = linkedAccount.account_last4;
      const [{ balance }] = await manager.query('SELECT COALESCE(SUM(points),0) balance FROM wallet_transactions WHERE wallet_id=?', [wallet.wallet_id]);
      if (Number(balance) < dto.points) throw new BadRequestException('Số dư điểm không đủ.');

      const [{ usedToday }] = await manager.query(
        `SELECT COALESCE(SUM(points),0) usedToday FROM cashout_requests
         WHERE user_id=? AND status IN ('PENDING_REVIEW','APPROVED','PAID')
           AND created_at>=CURDATE() AND created_at<CURDATE()+INTERVAL 1 DAY`,
        [userId],
      );
      if (Number(usedToday) + dto.points > dailyMaximum) throw new ConflictException('Bạn đã đạt hạn mức đổi điểm trong ngày.');

      const amount = (BigInt(dto.points) / BigInt(step)) * BigInt(vndStep);
      if (amount <= 0n || amount > MAX_SAFE_VND) throw new BadRequestException('Số tiền đổi vượt giới hạn hỗ trợ.');
      const inserted = await manager.query(
        `INSERT INTO cashout_requests(wallet_id,user_id,bank_account_id,points,amount_vnd,points_per_step,vnd_per_step,
          policy_version,bank_name,recipient_cipher,account_last4,status,idempotency_key)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,'PENDING_REVIEW',?)`,
        [wallet.wallet_id, userId, linkedAccount.bank_account_id, dto.points, amount.toString(), step, vndStep, Number(policy.version),
          bankName, recipientCipher, accountLast4, dto.idempotencyKey],
      );
      const cashoutId = String(inserted.insertId);
      await manager.query(
        `INSERT INTO wallet_transactions(wallet_id,txn_type,points,cashout_id,note)
         VALUES(?,'CASHOUT',?,?,?)`,
        [wallet.wallet_id, -dto.points, cashoutId, `Đổi điểm thành tiền · yêu cầu #${cashoutId}`],
      );
      let status = 'PENDING_REVIEW';
      let transferReference: string | undefined;
      if (linkedAccount.bank_name === 'Family Bank' && linkedAccount.verification_method === 'EMAIL') {
        const transfer = await this.transferFromAdminSource(manager, cashoutId, linkedAccount.bank_account_id,
          amount.toString());
        transferReference = transfer.reference;
        await manager.query(
          `UPDATE cashout_requests SET status='PAID',transfer_reference=?,reviewed_by=?,reviewed_at=NOW(),
           paid_by=?,paid_at=NOW() WHERE cashout_id=?`,
          [transferReference, transfer.actorId, transfer.actorId, cashoutId],
        );
        status = 'PAID';
      } else if (linkedAccount.verification_method === 'BANK' && linkedAccount.bank_identity_id) {
        const transfer = await this.transferFromAdminSource(manager, cashoutId, linkedAccount.bank_account_id,
          amount.toString());
        transferReference = transfer.reference;
        await manager.query(
          `UPDATE cashout_requests SET status='PAID',transfer_reference=?,reviewed_by=?,reviewed_at=NOW(),
           paid_by=?,paid_at=NOW() WHERE cashout_id=?`,
          [transferReference, transfer.actorId, transfer.actorId, cashoutId],
        );
        status = 'PAID';
      }
      await this.audit(manager, userId, 'CREATE_CASHOUT_REQUEST', 'CASHOUT', cashoutId, { points: dto.points, amountVnd: amount.toString() });
      return { invalidEmailOtp: false as const, cashoutId, points: dto.points, amountVnd: amount.toString(), status, transferReference, idempotent: false };
      });
      if ('invalidEmailOtp' in txResult && txResult.invalidEmailOtp) {
        throw new BadRequestException('Mã email không khớp yêu cầu đổi điểm hoặc đã hết hạn.');
      }
      const { invalidEmailOtp: _ignored, ...response } = txResult as any;
      return response;
    } catch (error) {
      const [existing] = await this.db.query(
        `SELECT cashout_id,user_id,bank_account_id,points,policy_version,amount_vnd,status FROM cashout_requests WHERE idempotency_key=?`,
        [dto.idempotencyKey],
      );
      if (existing) {
        if (String(existing.user_id) !== userId || Number(existing.points) !== dto.points ||
          Number(existing.policy_version) !== dto.policyVersion ||
          (existing.bank_account_id !== null && Number(existing.bank_account_id) !== dto.bankAccountId)) {
          throw new ConflictException('Khóa giao dịch đã được sử dụng cho yêu cầu khác.');
        }
        return { cashoutId: String(existing.cashout_id), points: Number(existing.points), amountVnd: String(existing.amount_vnd), status: existing.status, idempotent: true };
      }
      throw error;
    }
  }

  adminList(search = '', status = '', page = '1', pageSize = '20') {
    if (status && !statuses.includes(status)) throw new BadRequestException('Invalid cash-out status');
    const paging = pageOptions(page, pageSize);
    const term = `%${escapeLike(search)}%`;
    const params = [term, term, term, status, status];
    const where = `WHERE (CAST(c.cashout_id AS CHAR) LIKE ? ESCAPE '\\\\' OR u.full_name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\')
      AND (?='' OR c.status=?)`;
    return pagedQuery(
      this.db,
      `SELECT c.cashout_id,c.points,c.amount_vnd,c.status,c.bank_name,c.account_last4,
              c.transfer_reference,c.created_at,c.reviewed_at,c.paid_at,u.full_name,u.email
       FROM cashout_requests c JOIN users u ON u.user_id=c.user_id ${where}
       ORDER BY c.created_at DESC,c.cashout_id DESC`,
      `SELECT COUNT(*) total FROM cashout_requests c JOIN users u ON u.user_id=c.user_id ${where}`,
      params,
      paging,
    );
  }

  async adminDetail(cashoutId: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const [request] = await manager.query(
        `SELECT c.*,u.full_name,u.email FROM cashout_requests c JOIN users u ON u.user_id=c.user_id
         WHERE c.cashout_id=?`,
        [cashoutId],
      );
      if (!request) throw new NotFoundException('Cash-out request not found');
      let recipient: { accountHolderName: string; accountNumber: string };
      try { recipient = JSON.parse(new SecretBox().decrypt(request.recipient_cipher)); }
      catch { throw new ConflictException('Không thể giải mã thông tin nhận tiền. Kiểm tra khóa ENCRYPTION_KEY_BASE64.'); }
      await this.audit(manager, actorId, 'VIEW_CASHOUT_RECIPIENT', 'CASHOUT', cashoutId, undefined, ip);
      return {
        cashoutId: String(request.cashout_id), userId: String(request.user_id), fullName: request.full_name, email: request.email,
        points: Number(request.points), amountVnd: String(request.amount_vnd), pointsPerStep: Number(request.points_per_step),
        vndPerStep: Number(request.vnd_per_step), policyVersion: Number(request.policy_version), bankName: request.bank_name,
        payoutMode: request.bank_account_id ? 'SIMULATED_BANK' : 'LEGACY_MANUAL',
        accountHolderName: recipient.accountHolderName, accountNumber: recipient.accountNumber, status: request.status,
        decisionReason: request.decision_reason, transferReference: request.transfer_reference, createdAt: request.created_at,
        reviewedAt: request.reviewed_at, paidAt: request.paid_at,
      };
    });
  }

  approve(cashoutId: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, cashoutId);
      if (request.status !== 'PENDING_REVIEW') throw new ConflictException('Only requests awaiting review can be approved');
      await manager.query(
        `UPDATE cashout_requests SET status='APPROVED',reviewed_by=?,reviewed_at=NOW() WHERE cashout_id=?`,
        [actorId, cashoutId],
      );
      await this.audit(manager, actorId, 'APPROVE_CASHOUT', 'CASHOUT', cashoutId, { points: Number(request.points), amountVnd: String(request.amount_vnd) }, ip);
      return { ok: true, status: 'APPROVED' };
    });
  }

  reject(cashoutId: string, reason: string, actorId: string, ip?: string) {
    return this.failPending(cashoutId, reason, actorId, ip, 'REJECTED', 'REJECT_CASHOUT');
  }

  async adminSource() {
    const [row] = await this.db.query(
      `SELECT s.balance_vnd,s.updated_at,i.bank_name,i.account_holder_name,i.account_number
       FROM admin_payout_source s JOIN mock_bank_identities i ON i.bank_identity_id=s.bank_identity_id
       WHERE s.source_account_id=1`);
    return row ? { linked: true, bankName: row.bank_name, accountHolderName: row.account_holder_name,
      accountNumber: row.account_number, balanceVnd: String(row.balance_vnd), updatedAt: row.updated_at } : { linked: false };
  }

  async linkAdminSource(actorId: string, dto: AdminPayoutSourceDto) {
    this.assertMockBankingEnabled();
    const identity = await this.bankIdentity(dto);
    if (identity.bank_name !== 'Family Bank') {
      throw new BadRequestException('Tài khoản nguồn chi trả phải thuộc Family Bank.');
    }
    if (!identity.digital_otp_hash || !(await compare(dto.digitalOtp, identity.digital_otp_hash))) {
      throw new BadRequestException('Digital OTP của tài khoản nguồn không chính xác hoặc chưa được thiết lập.');
    }
    await this.db.transaction(async (manager) => {
      const [customerLink] = await manager.query(
        'SELECT bank_account_id FROM mock_bank_accounts WHERE bank_identity_id=? AND active=1 FOR UPDATE',
        [identity.bank_identity_id],
      );
      if (customerLink) {
        throw new ConflictException('Tài khoản Family Bank này đang được liên kết làm tài khoản nhận của khách hàng.');
      }
      const [existing] = await manager.query('SELECT bank_identity_id,balance_vnd FROM admin_payout_source WHERE source_account_id=1 FOR UPDATE');
      if (existing && BigInt(existing.balance_vnd) > 0n && Number(existing.bank_identity_id) !== Number(identity.bank_identity_id)) {
        throw new ConflictException('Tài khoản nguồn còn số dư mô phỏng. Hãy dùng hết hoặc giữ tài khoản hiện tại.');
      }
      await manager.query(
        `INSERT INTO admin_payout_source(source_account_id,bank_identity_id,linked_by) VALUES(1,?,?)
         ON DUPLICATE KEY UPDATE bank_identity_id=VALUES(bank_identity_id),linked_by=VALUES(linked_by)`,
        [identity.bank_identity_id, actorId]);
      await this.audit(manager, actorId, 'LINK_ADMIN_PAYOUT_SOURCE', 'ADMIN_PAYOUT_SOURCE', 1,
        { bankName: identity.bank_name, accountLast4: String(identity.account_number).slice(-4) });
    });
    return this.adminSource();
  }

  async topupAdminSource(actorId: string, dto: AdminSourceTopupDto) {
    await this.db.transaction(async (manager) => {
      const [source] = await manager.query('SELECT balance_vnd FROM admin_payout_source WHERE source_account_id=1 FOR UPDATE');
      if (!source) throw new ConflictException('Hãy liên kết tài khoản ngân hàng nguồn trước.');
      const balance = BigInt(source.balance_vnd) + BigInt(dto.amountVnd);
      if (balance > MAX_SAFE_VND) throw new BadRequestException('Số dư mô phỏng vượt giới hạn hỗ trợ.');
      await manager.query('UPDATE admin_payout_source SET balance_vnd=? WHERE source_account_id=1', [balance.toString()]);
      await manager.query('INSERT INTO admin_payout_ledger(amount_vnd,balance_after_vnd,created_by) VALUES(?,?,?)',
        [dto.amountVnd, balance.toString(), actorId]);
      await this.audit(manager, actorId, 'TOPUP_ADMIN_PAYOUT_SOURCE', 'ADMIN_PAYOUT_SOURCE', 1, { amountVnd: dto.amountVnd });
    });
    return this.adminSource();
  }

  adminSourceTransfers() {
    return this.db.query(
      `SELECT l.ledger_id,l.cashout_id,l.amount_vnd,l.balance_after_vnd,l.transfer_reference,l.created_at,
              c.bank_name,c.account_last4,u.full_name
       FROM admin_payout_ledger l LEFT JOIN cashout_requests c ON c.cashout_id=l.cashout_id
       LEFT JOIN users u ON u.user_id=c.user_id ORDER BY l.ledger_id DESC LIMIT 50`);
  }

  markPaid(cashoutId: string, transferReference: string | undefined, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, cashoutId);
      if (request.status !== 'APPROVED') throw new ConflictException('Only approved requests can be marked as paid');
      let reference = transferReference?.trim();
      if (request.bank_account_id) {
        const [recipient] = await manager.query('SELECT bank_account_id FROM mock_bank_accounts WHERE bank_account_id=? FOR UPDATE', [request.bank_account_id]);
        if (!recipient) throw new ConflictException('Tài khoản nhận tiền không còn tồn tại.');
        reference = (await this.transferFromAdminSource(manager, cashoutId, recipient.bank_account_id,
          String(request.amount_vnd), actorId, reference || undefined)).reference;
      } else {
        if (!reference) throw new BadRequestException('Vui lòng nhập mã giao dịch ngân hàng.');
        await this.transferFromAdminSource(manager, cashoutId, null, String(request.amount_vnd), actorId, reference);
      }
      if (!reference) throw new BadRequestException('Vui lòng nhập mã giao dịch ngân hàng.');
      await manager.query(
        `UPDATE cashout_requests SET status='PAID',transfer_reference=?,paid_by=?,paid_at=NOW()
         WHERE cashout_id=?`,
        [reference, actorId, cashoutId],
      );
      await this.audit(manager, actorId, 'MARK_CASHOUT_PAID', 'CASHOUT', cashoutId, { transferReference: reference }, ip);
      return { ok: true, status: 'PAID', transferReference: reference };
    });
  }

  private async transferFromAdminSource(manager: EntityManager, cashoutId: string, bankAccountId: number | null,
    amountVnd: string, actorId?: string, suppliedReference?: string) {
    const [source] = await manager.query(
      `SELECT s.balance_vnd,s.linked_by,i.bank_name FROM admin_payout_source s
       JOIN mock_bank_identities i ON i.bank_identity_id=s.bank_identity_id
       WHERE s.source_account_id=1 FOR UPDATE`);
    if (!source) throw new ConflictException('Admin chưa liên kết tài khoản ngân hàng nguồn.');
    if (source.bank_name !== 'Family Bank') throw new ConflictException('Tài khoản nguồn phải thuộc Family Bank.');
    if (BigInt(source.balance_vnd) < BigInt(amountVnd)) throw new ConflictException('Số dư tài khoản nguồn không đủ để chi tiền.');
    const balance = BigInt(source.balance_vnd) - BigInt(amountVnd);
    const reference = suppliedReference ?? `SIM-ADMIN-${randomUUID()}`;
    const payerId = actorId ?? String(source.linked_by);
    await manager.query('UPDATE admin_payout_source SET balance_vnd=? WHERE source_account_id=1', [balance.toString()]);
    if (bankAccountId !== null) {
      await manager.query('UPDATE mock_bank_accounts SET balance_vnd=balance_vnd+? WHERE bank_account_id=?',
        [amountVnd, bankAccountId]);
      await manager.query('INSERT INTO mock_bank_transfers(bank_account_id,cashout_id,amount_vnd,transfer_reference) VALUES(?,?,?,?)',
        [bankAccountId, cashoutId, amountVnd, reference]);
    }
    await manager.query('INSERT INTO admin_payout_ledger(cashout_id,amount_vnd,balance_after_vnd,transfer_reference,created_by) VALUES(?,?,?,?,?)',
      [cashoutId, `-${amountVnd}`, balance.toString(), reference, payerId]);
    return { reference, actorId: payerId };
  }

  fail(cashoutId: string, reason: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, cashoutId);
      if (request.status !== 'APPROVED') throw new ConflictException('Only approved requests with a confirmed failed transfer can be refunded');
      const pointsRefunded = await this.refund(manager, request, cashoutId, reason, actorId, ip, 'FAILED', 'FAIL_CASHOUT');
      return { ok: true, status: 'FAILED', pointsRefunded };
    });
  }

  private async failPending(cashoutId: string, reason: string, actorId: string, ip: string | undefined, status: 'REJECTED' | 'FAILED', action: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, cashoutId);
      if (request.status !== 'PENDING_REVIEW') throw new ConflictException('Only requests awaiting review can be rejected');
      const pointsRefunded = await this.refund(manager, request, cashoutId, reason, actorId, ip, status, action);
      return { ok: true, status, pointsRefunded };
    });
  }

  private async lockRequest(manager: EntityManager, cashoutId: string) {
    const [request] = await manager.query(
      `SELECT cashout_id,wallet_id,user_id,bank_account_id,points,amount_vnd,status FROM cashout_requests
       WHERE cashout_id=? FOR UPDATE`,
      [cashoutId],
    );
    if (!request) throw new NotFoundException('Cash-out request not found');
    return request;
  }

  private async refund(
    manager: EntityManager,
    request: any,
    cashoutId: string,
    reason: string,
    actorId: string,
    ip: string | undefined,
    status: 'REJECTED' | 'FAILED',
    action: string,
  ) {
    const [debit] = await manager.query(
      `SELECT transaction_id FROM wallet_transactions
       WHERE cashout_id=? AND txn_type='CASHOUT' AND points<0 LIMIT 1 FOR UPDATE`,
      [cashoutId],
    );
    const pointsRefunded = debit ? Number(request.points) : 0;

    await manager.query(
      `UPDATE cashout_requests SET status=?,decision_reason=?,reviewed_by=?,reviewed_at=COALESCE(reviewed_at,NOW())
       WHERE cashout_id=?`,
      [status, reason.trim().slice(0, 255), actorId, cashoutId],
    );
    if (pointsRefunded > 0) {
      await manager.query(
        `INSERT INTO wallet_transactions(wallet_id,txn_type,points,cashout_id,created_by,note)
         VALUES(?,'CASHOUT_REFUND',?,?,?,?)`,
        [request.wallet_id, pointsRefunded, cashoutId, actorId, `Hoàn điểm yêu cầu #${cashoutId}: ${reason.trim().slice(0, 160)}`],
      );
    }
    await this.audit(manager, actorId, action, 'CASHOUT', cashoutId, { reason: reason.trim().slice(0, 255), pointsRefunded }, ip);
    return pointsRefunded;
  }

  private audit(manager: EntityManager, userId: string, action: string, entityType: string, entityId: string | number, detail?: unknown, ip?: string) {
    return manager.query(
      `INSERT INTO audit_logs(user_id,action,entity_type,entity_id,detail,ip_address) VALUES(?,?,?,?,?,?)`,
      [userId, action, entityType, entityId, detail == null ? null : JSON.stringify(detail), ip ?? null],
    );
  }
}
