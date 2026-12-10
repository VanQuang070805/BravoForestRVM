import { CashoutsService } from './cashouts.service';
import { SecretBox } from '../../common/security';

jest.mock('bcrypt', () => ({ compare: jest.fn().mockResolvedValue(true) }));

describe('cash-out refunds', () => {
  const request = { wallet_id: 2, points: 500 };

  it('does not mint points when a legacy request has no debit ledger entry', async () => {
    const manager = { query: jest.fn().mockResolvedValue([]) };
    const service = new CashoutsService({} as never);
    const refund = (service as any).refund.bind(service);

    const pointsRefunded = await refund(
      manager,
      request,
      '1',
      'Yêu cầu cũ chưa trừ điểm',
      'admin-1',
      undefined,
      'REJECTED',
      'REJECT_CASHOUT',
    );

    expect(pointsRefunded).toBe(0);
    expect(manager.query.mock.calls.some(([sql]: [string]) => sql.includes("'CASHOUT_REFUND'"))).toBe(false);
    expect(manager.query.mock.calls.at(-1)?.[1]?.[4]).toContain('"pointsRefunded":0');
  });

  it('returns the requested points when the matching debit exists', async () => {
    const manager = {
      query: jest.fn().mockResolvedValueOnce([{ transaction_id: 12 }]).mockResolvedValue([]),
    };
    const service = new CashoutsService({} as never);
    const refund = (service as any).refund.bind(service);

    const pointsRefunded = await refund(
      manager,
      request,
      '2',
      'Chuyển khoản thất bại',
      'admin-1',
      undefined,
      'FAILED',
      'FAIL_CASHOUT',
    );

    expect(pointsRefunded).toBe(500);
    expect(manager.query.mock.calls.some(([sql]: [string]) => sql.includes("'CASHOUT_REFUND'"))).toBe(true);
  });
});

describe('simulated bank payout', () => {
  it('checks the Family Bank account holder before sending email OTP', async () => {
    const db = { query: jest.fn().mockResolvedValue([{ bank_identity_id: 11, account_holder_name: 'FAMILY BANK DEMO' }]) };
    const service = new CashoutsService(db as never);
    await expect(service.sendRecipientOtp('9', { bankName: 'Family Bank', accountNumber: '888800001234',
      accountHolderName: 'FamilyCustomer2026!' })).rejects.toThrow('tên chủ tài khoản');
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('automatically pays a valid Family Bank recipient from the admin source', async () => {
    const decrypt = jest.spyOn(SecretBox.prototype, 'decrypt').mockReturnValue(JSON.stringify({
      accountNumber: '888800001234', accountHolderName: 'FAMILY BANK DEMO',
    }));
    const manager = { query: jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('WHERE idempotency_key=? FOR UPDATE')) return [];
      if (sql.includes('FROM cashout_policy')) return [{ enabled: 1, points_per_step: 10, vnd_per_step: 1,
        min_points: 10, max_points_per_request: 200, max_points_per_day: 200, version: 1 }];
      if (sql.includes('FROM wallets WHERE')) return [{ wallet_id: 7, status: 'ACTIVE' }];
      if (sql.includes('FROM mock_bank_accounts')) return [{ bank_account_id: 3, bank_identity_id: 11,
        verification_method: 'EMAIL', bank_name: 'Family Bank', recipient_cipher: 'cipher', account_last4: '1234' }];
      if (sql.includes('FROM mock_bank_identities')) return [{ bank_name: 'Family Bank',
        account_holder_name: 'FAMILY BANK DEMO', account_number: '888800001234' }];
      if (sql.includes('SUM(points),0) usedToday')) return [{ usedToday: 0 }];
      if (sql.includes('SUM(points)')) return [{ balance: 500 }];
      if (sql.includes('FROM admin_payout_source')) return [{ balance_vnd: '1000000', linked_by: 1, bank_name: 'Family Bank' }];
      if (sql.includes('INSERT INTO cashout_requests')) return { insertId: 42 };
      return [];
    }) };
    const db = { query: jest.fn(async (sql: string) => sql.includes('FROM users') ? [{ password_hash: 'hash' }] : []),
      transaction: jest.fn((callback: (value: typeof manager) => Promise<unknown>) => callback(manager)) };
    const service = new CashoutsService(db as never);
    jest.spyOn(service as any, 'checkEmailChallenge').mockResolvedValue({
      bankAccountId: 3, points: 100, policyVersion: 1, idempotencyKey: 'one-request',
    });
    try {
      const result = await service.submit('9', { points: 100, policyVersion: 1, idempotencyKey: 'one-request',
        bankAccountId: 3, currentPassword: 'password123', emailChallengeId: 'a'.repeat(36), emailOtp: '123456' });
      expect(result).toMatchObject({ status: 'PAID', amountVnd: '10', idempotent: false });
      expect(manager.query.mock.calls.find(([sql]) => sql.includes('UPDATE admin_payout_source'))?.[1]).toEqual(['999990']);
      expect(manager.query.mock.calls.find(([sql]) => sql.includes('UPDATE mock_bank_accounts SET balance_vnd'))?.[1]).toEqual(['10', 3]);
      expect(manager.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO mock_bank_transfers'))).toHaveLength(1);
      expect(manager.query.mock.calls.find(([sql]) => sql.includes("SET status='PAID'"))?.[1]?.[1]).toBe('1');
    } finally { decrypt.mockRestore(); }
  });

  it('refuses a payout when the admin source has insufficient funds', async () => {
    const manager = { query: jest.fn(async (sql: string, _params?: unknown[]) =>
      sql.includes('FROM admin_payout_source') ? [{ balance_vnd: '4', linked_by: 1, bank_name: 'Family Bank' }] : []) };
    const service = new CashoutsService({} as never);
    await expect((service as any).transferFromAdminSource(manager, '42', 3, '10')).rejects.toThrow('không đủ');
    expect(manager.query.mock.calls.some(([sql]) => sql.includes('UPDATE admin_payout_source'))).toBe(false);
  });

  it('debits the admin source when a manually approved request is marked paid', async () => {
    const manager = { query: jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM cashout_requests')) return [{ status: 'APPROVED', bank_account_id: 3, amount_vnd: '10' }];
      if (sql.includes('FROM mock_bank_accounts')) return [{ bank_account_id: 3 }];
      if (sql.includes('FROM admin_payout_source')) return [{ balance_vnd: '100', linked_by: 1, bank_name: 'Family Bank' }];
      return [];
    }) };
    const db = { transaction: jest.fn((callback: (value: typeof manager) => Promise<unknown>) => callback(manager)) };
    const service = new CashoutsService(db as never);
    await expect(service.markPaid('42', undefined, '1')).resolves.toMatchObject({ status: 'PAID' });
    expect(manager.query.mock.calls.find(([sql]) => sql.includes('UPDATE admin_payout_source'))?.[1]).toEqual(['90']);
    expect(manager.query.mock.calls.find(([sql]) => sql.includes('UPDATE mock_bank_accounts SET balance_vnd'))?.[1]).toEqual(['10', 3]);
  });
});
