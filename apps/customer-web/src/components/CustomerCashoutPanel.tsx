'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import dynamic from 'next/dynamic';
import { ArrowRight, ArrowUpRight, Banknote, Check, Clock3, Landmark, ShieldCheck } from 'lucide-react';
import { ApiError, apiPost, createIdempotencyKey } from '../lib/api';
import { rowsFrom, useApi } from '../lib/use-api';

const CodeSlots = dynamic(() => import('./react-bits/CodeSlots'), { ssr: false });

type Policy = {
  enabled?: boolean;
  configured?: boolean;
  pointsPerStep?: number | null;
  vndPerStep?: number | null;
  minPoints?: number | null;
  maxPointsPerRequest?: number | null;
  maxPointsPerDay?: number | null;
  version?: number;
};
type Row = Record<string, any>;
type MockBankAccount = { linked: true; bankAccountId: number; bankName: string; accountHolderName: string; accountNumber: string; accountLast4: string; balanceVnd: string; verificationMethod: 'BANK' | 'EMAIL' };
type MockBankResponse = MockBankAccount | { linked: false };

const fmtNumber = (value: number | string) => Number(value || 0).toLocaleString('vi-VN');
const fmtVnd = (value: number | string) => `${fmtNumber(value)} ₫`;
const dateLabel = (value: unknown) => value ? new Date(String(value)).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const otpErrorMessage = (error: unknown) => error instanceof ApiError && error.status === 429
  ? 'Bạn đã yêu cầu mã quá nhiều lần. Vui lòng đợi khoảng 1 phút rồi thử lại.'
  : error instanceof Error ? error.message : 'Không thể xử lý mã OTP lúc này.';

const statusLabel: Record<string, string> = {
  PENDING_REVIEW: 'Đang chờ duyệt', APPROVED: 'Đã duyệt', PAID: 'Đã chuyển tiền',
  REJECTED: 'Đã từ chối · đã hoàn điểm', FAILED: 'Chuyển khoản lỗi · đã hoàn điểm',
};

export function CustomerCashoutPanel({ pointsBalance, onSubmitted }: { pointsBalance: number | null; onSubmitted: () => void }) {
  const policyQuery = useApi<Policy>('/cashouts/policy');
  const bankQuery = useApi<MockBankResponse>('/mock-bank/account');
  const bankAccount = bankQuery.data?.linked ? bankQuery.data : null;
  const [linkBusy, setLinkBusy] = useState(false);
  const linkingRef = useRef(false);
  const [recipientSendReadyAt, setRecipientSendReadyAt] = useState(0);
  const [linkNotice, setLinkNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [selectedBank, setSelectedBank] = useState('Family Bank');
  const [editingRecipient, setEditingRecipient] = useState(false);
  const [recipientHolderName, setRecipientHolderName] = useState('');
  const [recipientChallengeId, setRecipientChallengeId] = useState('');
  const [recipientEmailHint, setRecipientEmailHint] = useState('');
  const [recipientOtp, setRecipientOtp] = useState('');
  const [linkAccountNumber, setLinkAccountNumber] = useState('');
  const [cashoutChallengeId, setCashoutChallengeId] = useState('');
  const [cashoutOtp, setCashoutOtp] = useState('');
  const [cashoutEmailHint, setCashoutEmailHint] = useState('');
  const [cashoutSendReadyAt, setCashoutSendReadyAt] = useState(0);
  const [now, setNow] = useState(0);
  const [page, setPage] = useState(1);
  const requestsQuery = useApi<unknown>(`/cashouts?page=${page}&pageSize=5`);
  const requests = rowsFrom<Row>(requestsQuery.data);
  const pageInfo = requestsQuery.data && typeof requestsQuery.data === 'object' ? requestsQuery.data as Row : {};
  const policy = policyQuery.data;
  const [points, setPoints] = useState('');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (recipientSendReadyAt <= Date.now() && cashoutSendReadyAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (recipientSendReadyAt <= current && cashoutSendReadyAt <= current) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recipientSendReadyAt, cashoutSendReadyAt]);
  const recipientWait = Math.max(0, Math.ceil((recipientSendReadyAt - (now || Date.now())) / 1000));
  const cashoutWait = Math.max(0, Math.ceil((cashoutSendReadyAt - (now || Date.now())) / 1000));

  const pointsPerStep = Number(policy?.pointsPerStep || 0);
  const vndPerStep = Number(policy?.vndPerStep || 0);
  const amountVnd = useMemo(() => {
    const value = Number(points);
    return value > 0 && pointsPerStep > 0 && value % pointsPerStep === 0
      ? (value / pointsPerStep) * vndPerStep
      : 0;
  }, [points, pointsPerStep, vndPerStep]);

  const quickPointOptions = useMemo(() => {
    const min = Number(policy?.minPoints || 0);
    const max = Math.min(Number(policy?.maxPointsPerRequest || 0), pointsBalance ?? 0);
    if (!pointsPerStep || max < min) return [];
    const presets = [100, 500, 1000, 2000, 5000, 10000];
    return presets.filter((value) => value >= min && value <= max && value % pointsPerStep === 0).slice(0, 5);
  }, [policy?.minPoints, policy?.maxPointsPerRequest, pointsBalance, pointsPerStep]);

  const linkBank = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (linkingRef.current) return;
    if (selectedBank !== 'Demo Bank' && !recipientChallengeId && recipientSendReadyAt > Date.now()) return;
    linkingRef.current = true;
    setLinkBusy(true);
    setLinkNotice(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      if (selectedBank !== 'Demo Bank') {
        if (!recipientChallengeId) {
          const result = await apiPost<{ challengeId: string; emailHint: string }>('/cashouts/recipient/send-otp', {
            bankName: selectedBank, accountNumber: form.get('accountNumber'), accountHolderName: form.get('accountHolderName'),
          });
          setRecipientChallengeId(result.challengeId);
          setRecipientEmailHint(result.emailHint);
          setRecipientOtp('');
          setRecipientSendReadyAt(Date.now() + 60_000);
          setNow(Date.now());
          setLinkNotice({ kind: 'success', text: `Đã gửi mã xác nhận đến ${result.emailHint}. Nhập mã để lưu tài khoản nhận tiền.` });
          return;
        }
        if (!/^\d{6}$/.test(recipientOtp)) {
          setLinkNotice({ kind: 'error', text: 'Vui lòng nhập đủ 6 chữ số mã OTP.' });
          return;
        }
        await apiPost('/cashouts/recipient/verify-otp', { challengeId: recipientChallengeId, emailOtp: recipientOtp });
        setRecipientChallengeId(''); setRecipientOtp(''); setEditingRecipient(false);
      } else {
        await apiPost('/mock-bank/link', {
          accountNumber: form.get('accountNumber'), approvalCode: form.get('approvalCode'),
          currentPassword: form.get('currentPassword'),
        });
      }
      formElement.reset();
      setLinkAccountNumber('');
      setRecipientHolderName('');
      bankQuery.refresh();
      setLinkNotice({ kind: 'success', text: 'Đã lưu và xác thực tài khoản nhận tiền.' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) { setRecipientSendReadyAt(Date.now() + 60_000); setNow(Date.now()); }
      setLinkNotice({ kind: 'error', text: otpErrorMessage(error) });
    } finally {
      linkingRef.current = false;
      setLinkBusy(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;
    setNotice(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const numericPoints = Number(form.get('points'));
    if (!policy?.enabled || !policy.configured || !bankAccount) return;
    if (!Number.isSafeInteger(numericPoints) || numericPoints < Number(policy.minPoints) || numericPoints > Number(policy.maxPointsPerRequest) || numericPoints % pointsPerStep !== 0) {
      setNotice({ kind: 'error', text: 'Số điểm chưa đúng giới hạn hoặc bước quy đổi.' });
      return;
    }
    if (pointsBalance === null || numericPoints > pointsBalance) {
      setNotice({ kind: 'error', text: 'Số dư điểm hiện tại không đủ.' });
      return;
    }
    if (bankAccount.verificationMethod === 'EMAIL' && !cashoutChallengeId) {
      if (cashoutSendReadyAt > Date.now()) return;
      submittingRef.current = true;
      setBusy(true);
      try {
        const idempotencyKey = idempotencyKeyRef.current ?? (idempotencyKeyRef.current = createIdempotencyKey());
        const result = await apiPost<{ challengeId: string; emailHint: string }>('/cashouts/send-otp', {
          bankAccountId: bankAccount.bankAccountId, points: numericPoints, policyVersion: policy.version,
          idempotencyKey, currentPassword: form.get('currentPassword'),
        });
        setCashoutChallengeId(result.challengeId);
        setCashoutEmailHint(result.emailHint);
        setCashoutOtp('');
        setCashoutSendReadyAt(Date.now() + 60_000);
        setNow(Date.now());
        setNotice({ kind: 'success', text: `Mã xác nhận đã gửi đến ${result.emailHint}. Nhập đúng mã để gửi yêu cầu đổi điểm.` });
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) { setCashoutSendReadyAt(Date.now() + 60_000); setNow(Date.now()); }
        setNotice({ kind: 'error', text: otpErrorMessage(error) });
      } finally { submittingRef.current = false; setBusy(false); }
      return;
    }
    if (bankAccount.verificationMethod === 'EMAIL' && cashoutChallengeId && !/^\d{6}$/.test(cashoutOtp)) {
      setNotice({ kind: 'error', text: 'Vui lòng nhập đủ 6 chữ số mã OTP xác nhận giao dịch.' });
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const result = await apiPost<{ status: string; amountVnd?: string; transferReference?: string }>('/cashouts', {
        points: numericPoints,
        policyVersion: policy.version,
        idempotencyKey: idempotencyKeyRef.current ?? (idempotencyKeyRef.current = createIdempotencyKey()),
        bankAccountId: bankAccount.bankAccountId,
        currentPassword: form.get('currentPassword'),
        ...(bankAccount.verificationMethod === 'EMAIL' ? { emailChallengeId: cashoutChallengeId, emailOtp: cashoutOtp } : {}),
      });
      setNotice({ kind: 'success', text: result.status === 'PAID' ? `Đã chuyển ${fmtVnd(result.amountVnd ?? amountVnd)} vào tài khoản giả lập. Mã: ${result.transferReference ?? 'xem lịch sử'}.` : 'Đã gửi yêu cầu đổi tiền.' });
      idempotencyKeyRef.current = null;
      setCashoutChallengeId(''); setCashoutOtp(''); setCashoutEmailHint('');
      setPoints('');
      formElement.reset();
      requestsQuery.refresh();
      bankQuery.refresh();
      window.dispatchEvent(new Event('bravoforest:wallet-updated'));
      onSubmitted();
    } catch (error) {
      setNotice({ kind: 'error', text: otpErrorMessage(error) });
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="customer-cashout" aria-labelledby="cashout-title">
      <div className="customer-cashout-heading">
        <div>
          <p className="customer-cashout-kicker">TỪ ĐIỂM THƯỞNG ĐẾN TÀI KHOẢN NGÂN HÀNG</p>
          <h2 id="cashout-title">Đổi điểm thành tiền</h2>
          <p className="customer-cashout-lead">Xem trước số tiền nhận được và theo dõi từng yêu cầu tại đây.</p>
        </div>
        <span className="customer-cashout-secure"><ShieldCheck size={16} aria-hidden="true" /> Thông tin nhận tiền được mã hóa</span>
      </div>

      <div className="cashout-recipient-box">
        <div className="cashout-recipient-header">
          <div className="cashout-recipient-title">
            <span className="cashout-recipient-icon" aria-hidden="true"><Banknote size={18} /></span>
            <div>
              <h3>Chuyển tiền đến</h3>
              <p>Tài khoản ngân hàng nhận tiền mô phỏng khi bạn quy đổi điểm thưởng.</p>
            </div>
          </div>
          {bankAccount && !editingRecipient && (
            <button
              type="button"
              className="payout-edit"
              onClick={() => {
                setEditingRecipient(true);
                setSelectedBank(bankAccount.bankName);
                setLinkAccountNumber(bankAccount.accountNumber);
                setRecipientHolderName(bankAccount.accountHolderName);
                setRecipientChallengeId('');
                setRecipientOtp('');
                setCashoutChallengeId('');
                setCashoutOtp('');
                idempotencyKeyRef.current = null;
                setLinkNotice(null);
              }}
            >
              Chỉnh sửa
            </button>
          )}
        </div>

        {bankQuery.loading ? (
          <p className="cashout-helper-copy">Đang tải tài khoản…</p>
        ) : bankQuery.error ? (
          <p className="cashout-notice error" role="alert">Không tải được tài khoản nhận tiền.</p>
        ) : bankAccount && !editingRecipient ? (
          <div className="payout-recipient-card">
            <div><span>Ngân hàng</span><strong>{bankAccount.bankName}</strong></div>
            <div><span>Số tài khoản</span><strong>{bankAccount.accountNumber}</strong></div>
            <div><span>Chủ tài khoản</span><strong>{bankAccount.accountHolderName}</strong></div>
            <div className="payout-recipient-footer">
              <small>Số dư tiền mô phỏng đã nhận: <strong>{fmtVnd(bankAccount.balanceVnd)}</strong></small>
              {bankAccount.bankName === 'Demo Bank' && (
                <a className="payout-bank-link" href="/demo-bank" target="_blank" rel="noreferrer">
                  <Landmark size={14} aria-hidden="true" />
                  <span>Mở Demo Bank</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        ) : (
          <form className="cashout-form cashout-recipient-form" onSubmit={linkBank}>
            <p className="cashout-helper-copy">
              Mã xác nhận sẽ được gửi đến email bạn đã đăng ký. Xác thực email không xác minh quyền sở hữu tài khoản ngân hàng; chuyển tiền tại đây chỉ là mô phỏng.
            </p>

            {selectedBank === 'Demo Bank' && (
              <div className="cashout-bank-banner">
                <div>
                  <strong>Liên kết bằng mã chấp thuận từ Demo Bank</strong>
                  <span>Đăng nhập tại cổng Demo Bank để lấy mã chấp thuận 6 chữ số rồi nhập bên dưới.</span>
                </div>
                <a className="payout-bank-link" href="/demo-bank" target="_blank" rel="noreferrer">
                  <Landmark size={14} aria-hidden="true" />
                  <span>Mở Demo Bank</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            )}

            <div className="cashout-field-grid">
              <label className="cashout-field">
                <span>Ngân hàng</span>
                <select value={selectedBank} onChange={(event) => { setSelectedBank(event.target.value); setRecipientChallengeId(''); setRecipientOtp(''); }}>
                  <option>Family Bank</option>
                  <option>Vietcombank</option>
                  <option>BIDV</option>
                  <option>VietinBank</option>
                  <option>Techcombank</option>
                  <option>MB Bank</option>
                  <option>ACB</option>
                  <option>Demo Bank</option>
                </select>
              </label>

              <label className="cashout-field">
                <span>Số tài khoản ngân hàng</span>
                <input
                  name="accountNumber"
                  required
                  minLength={6}
                  maxLength={34}
                  inputMode="numeric"
                  pattern="[0-9]{6,34}"
                  value={linkAccountNumber}
                  onChange={(event) => { setLinkAccountNumber(event.target.value); setRecipientChallengeId(''); }}
                  placeholder="Ví dụ: 888800002026"
                />
              </label>
            </div>

            {selectedBank === 'Demo Bank' ? (
              <div className="cashout-field-grid">
                <label className="cashout-field">
                  <span>Mã chấp thuận liên kết từ ngân hàng</span>
                  <input name="approvalCode" required minLength={6} maxLength={6} inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" placeholder="6 chữ số" />
                </label>
                <label className="cashout-field">
                  <span>Mật khẩu BravoForest</span>
                  <input name="currentPassword" type="password" required minLength={8} maxLength={72} autoComplete="current-password" placeholder="Nhập mật khẩu tài khoản" />
                </label>
              </div>
            ) : (
              <>
                <label className="cashout-field">
                  <span>Tên chủ tài khoản</span>
                  <input
                    name="accountHolderName"
                    required
                    minLength={2}
                    maxLength={120}
                    value={recipientHolderName}
                    onChange={(event) => { setRecipientHolderName(event.target.value); setRecipientChallengeId(''); }}
                    placeholder="Ví dụ: NGUYEN VAN THINH"
                  />
                  {selectedBank === 'Family Bank' && (
                    <small>Tài khoản demo sẵn sàng: 888800002026 (NGUYEN VAN THINH) hoặc 888800001234 (FAMILY BANK DEMO).</small>
                  )}
                </label>

                {recipientChallengeId && (
                  <div className="cashout-otp-panel">
                    <div className="cashout-otp-panel-head">
                      <div>
                        <strong>Xác thực mã OTP qua email</strong>
                        <span>Nhập mã 6 chữ số đã gửi đến <b>{recipientEmailHint}</b></span>
                      </div>
                      <button
                        type="button"
                        className="payout-edit"
                        onClick={() => {
                          setRecipientChallengeId('');
                          setRecipientOtp('');
                          setLinkNotice(null);
                        }}
                      >
                        Đổi thông tin
                      </button>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 4px' }}>
                      <CodeSlots
                        length={6}
                        value={recipientOtp}
                        onChange={(code) => {
                          setRecipientOtp(code);
                          if (linkNotice?.kind === 'error') setLinkNotice(null);
                        }}
                        autoFocus
                        status={linkNotice?.kind === 'error' ? 'error' : recipientOtp.length === 6 ? 'success' : 'idle'}
                        ariaLabel={`Mã OTP gửi đến ${recipientEmailHint}`}
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {linkNotice && <p className={`cashout-notice ${linkNotice.kind}`} role={linkNotice.kind === 'error' ? 'alert' : 'status'}>{linkNotice.text}</p>}

            <div className="payout-form-actions">
              {bankAccount && (
                <button
                  type="button"
                  className="payout-cancel-btn"
                  onClick={() => { setEditingRecipient(false); setRecipientChallengeId(''); setLinkNotice(null); }}
                >
                  Hủy
                </button>
              )}
              <button className="cashout-submit" type="submit" disabled={linkBusy || (selectedBank !== 'Demo Bank' && !recipientChallengeId && recipientWait > 0)}>
                {linkBusy ? 'Đang xử lý…' : selectedBank === 'Demo Bank' ? 'Liên kết tài khoản' : recipientChallengeId ? 'Xác nhận và lưu' : recipientWait > 0 ? `Gửi lại sau ${recipientWait}s` : 'Gửi mã OTP'}
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          </form>
        )}
        {bankAccount && !editingRecipient && linkNotice && <p className={`cashout-notice ${linkNotice.kind}`} role={linkNotice.kind === 'error' ? 'alert' : 'status'} style={{ marginTop: 14 }}>{linkNotice.text}</p>}
      </div>

      <div className="customer-cashout-grid">
        {policyQuery.loading ? (
          <div className="cashout-state" role="status"><span className="cashout-skeleton" />Đang tải chính sách đổi điểm…</div>
        ) : policyQuery.error ? (
          <div className="cashout-state is-error" role="alert">Không tải được chính sách đổi tiền. Vui lòng thử tải lại trang.</div>
        ) : !policy?.enabled || !policy.configured ? (
          <div className="cashout-state" role="status">
            <Clock3 size={19} aria-hidden="true" />
            <div><strong>Tính năng đang tạm dừng</strong><span>BravoForest sẽ mở lại khi chính sách chi trả được cấu hình.</span></div>
          </div>
        ) : (
          <form
            className="cashout-form"
            onSubmit={submit}
            onChange={(event) => {
              const target = event.target;
              if (target instanceof HTMLInputElement && target.name === 'points') {
                idempotencyKeyRef.current = null;
                setCashoutChallengeId(''); setCashoutOtp(''); setCashoutEmailHint('');
              }
            }}
          >
            <div className="cashout-rate-line">
              <span>Tỷ lệ hiện tại</span>
              <strong>{fmtNumber(policy.pointsPerStep!)} điểm <ArrowRight size={14} aria-hidden="true" /> {fmtVnd(policy.vndPerStep!)}</strong>
            </div>
            <label className="cashout-field">
              <span>Số điểm muốn đổi</span>
              <input
                name="points" type="number" inputMode="numeric" required
                min={policy.minPoints!} max={Math.max(Number(policy.minPoints), Math.min(Number(policy.maxPointsPerRequest), pointsBalance ?? 0))}
                step={pointsPerStep} value={points} onChange={(event) => setPoints(event.target.value)}
                placeholder={`Tối thiểu ${fmtNumber(policy.minPoints!)} điểm`}
                aria-describedby="cashout-limits cashout-preview"
              />
              {quickPointOptions.length > 0 && (
                <div className="cashout-quick-picks" role="group" aria-label="Chọn nhanh số điểm">
                  {quickPointOptions.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={`cashout-chip ${Number(points) === option ? 'is-active' : ''}`}
                      onClick={() => {
                        setPoints(String(option));
                        idempotencyKeyRef.current = null;
                        setCashoutChallengeId('');
                        setCashoutOtp('');
                        setCashoutEmailHint('');
                      }}
                    >
                      {fmtNumber(option)} điểm
                    </button>
                  ))}
                </div>
              )}
              <small id="cashout-limits">Tối đa {fmtNumber(policy.maxPointsPerRequest!)} điểm/lần · {fmtNumber(policy.maxPointsPerDay!)} điểm/ngày</small>
            </label>
            <div className="cashout-preview" id="cashout-preview" aria-live="polite">
              <span>Tiền dự kiến nhận</span>
              <strong>{amountVnd > 0 ? fmtVnd(amountVnd) : '—'}</strong>
              <small>Điểm phải theo bội số {fmtNumber(pointsPerStep)}.</small>
            </div>
            <p>{bankAccount ? `Tiền mô phỏng sẽ vào ${bankAccount.bankName} ···· ${bankAccount.accountLast4}.` : 'Lưu tài khoản nhận tiền ở trên trước khi đổi điểm.'}</p>
            <label className="cashout-field"><span>Xác nhận bằng mật khẩu hiện tại</span><input name="currentPassword" type="password" required minLength={8} maxLength={72} autoComplete="current-password" placeholder="Mật khẩu tài khoản BravoForest" /></label>
            {bankAccount?.verificationMethod === 'EMAIL' && cashoutChallengeId && (
              <div className="cashout-otp-panel">
                <div className="cashout-otp-panel-head">
                  <div>
                    <strong>Xác nhận giao dịch đổi điểm</strong>
                    <span>Nhập mã OTP 6 chữ số đã gửi đến <b>{cashoutEmailHint}</b></span>
                  </div>
                  <button
                    type="button"
                    className="payout-edit"
                    disabled={busy || cashoutWait > 0}
                    onClick={() => {
                      setCashoutChallengeId('');
                      setCashoutOtp('');
                      setCashoutEmailHint('');
                      idempotencyKeyRef.current = null;
                    }}
                  >
                    {cashoutWait > 0 ? `Gửi lại sau ${cashoutWait}s` : 'Gửi lại mã'}
                  </button>
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 4px' }}>
                  <CodeSlots
                    length={6}
                    value={cashoutOtp}
                    autoComplete="off"
                    onChange={(code) => {
                      setCashoutOtp(code);
                      if (notice?.kind === 'error') setNotice(null);
                    }}
                    status={notice?.kind === 'error' ? 'error' : cashoutOtp.length === 6 ? 'success' : 'idle'}
                    ariaLabel={`Mã OTP gửi đến ${cashoutEmailHint}`}
                  />
                </div>
              </div>
            )}
            <label className="cashout-consent"><input name="acceptPolicy" type="checkbox" required /><span>{bankAccount?.bankName === 'Family Bank' ? 'Tôi xác nhận tỷ giá và số tiền dự kiến. Sau khi OTP hợp lệ, hệ thống sẽ trừ điểm và tự động chuyển tiền mô phỏng từ tài khoản nguồn sang Family Bank. Nếu số dư nguồn không đủ, giao dịch sẽ không thực hiện.' : 'Tôi xác nhận tỷ giá và số tiền dự kiến. Điểm sẽ được trừ khi gửi yêu cầu; admin chuyển tiền mô phỏng sau khi duyệt. Nếu yêu cầu bị từ chối hoặc chuyển thất bại, điểm được hoàn lại.'}</span></label>
            {notice && <p className={`cashout-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
            <button className="cashout-submit" type="submit" disabled={busy || !bankAccount || !amountVnd || pointsBalance === null || Number(points) > pointsBalance || (bankAccount?.verificationMethod === 'EMAIL' && !cashoutChallengeId && cashoutWait > 0)}>
              {busy ? 'Đang xử lý…' : <>{bankAccount?.verificationMethod === 'EMAIL' ? cashoutChallengeId ? 'Xác nhận đổi điểm' : cashoutWait > 0 ? `Gửi lại sau ${cashoutWait}s` : 'Gửi mã OTP' : 'Hoàn tất đổi điểm'} <ArrowRight size={16} aria-hidden="true" /></>}
            </button>
          </form>
        )}

        <div className="cashout-history">
            <div className="cashout-history-title"><div><Banknote size={18} aria-hidden="true" /><h3>Lịch sử yêu cầu</h3></div><span>{Number(pageInfo.total || 0).toLocaleString('vi-VN')}</span></div>
            {requestsQuery.loading ? <div className="cashout-empty">Đang tải lịch sử…</div> : requestsQuery.error ? <div className="cashout-empty is-error">Không tải được lịch sử đổi tiền.</div> : requests.length === 0 ? (
              <div className="cashout-empty"><Check size={19} aria-hidden="true" /><strong>Chưa có yêu cầu nào</strong><span>Các lần đổi điểm sẽ xuất hiện tại đây.</span></div>
            ) : (
              <div className="cashout-history-list">
                {requests.map((request) => {
                  const status = String(request.status || '');
                  return <article className="cashout-history-row" key={request.cashout_id}>
                    <div className="cashout-history-row-top"><strong>{fmtVnd(request.amount_vnd)}</strong><span className={`cashout-status ${status.toLowerCase()}`}>{statusLabel[status] || status}</span></div>
                    <p>{fmtNumber(request.points)} điểm · {String(request.bank_name || 'Ngân hàng')} ···· {String(request.account_last4 || '')}</p>
                    <time>{dateLabel(request.created_at)}</time>
                    {request.decision_reason && <small className="cashout-history-reason">{String(request.decision_reason)}</small>}
                    {request.transfer_reference && <small className="cashout-history-reason">Mã chuyển khoản: {String(request.transfer_reference)}</small>}
                  </article>;
                })}
              </div>
            )}
            <div className="cashout-pagination">
              <button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1 || requestsQuery.loading}>Trước</button>
              <span>{page} / {Math.max(1, Number(pageInfo.totalPages || 1))}</span>
              <button type="button" onClick={() => setPage((value) => value + 1)} disabled={page >= Number(pageInfo.totalPages || 1) || requestsQuery.loading}>Tiếp</button>
            </div>
        </div>
      </div>
    </section>
  );
}
