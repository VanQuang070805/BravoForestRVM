'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Check, Copy, Landmark, LogOut, ShieldCheck } from 'lucide-react';
import { apiPost } from '../../lib/api';

type BankResponse = {
  bankName: string;
  accountHolderName: string;
  accountNumber: string;
  approvalCode: string;
  expiresInSeconds: number;
  balanceVnd: string;
  transfers: { transfer_reference: string; amount_vnd: string; created_at: string }[];
};

const fmtVnd = (value: string | number) => `${Number(value || 0).toLocaleString('vi-VN')} ₫`;

export default function DemoBankPage() {
  const [account, setAccount] = useState<BankResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiPost<BankResponse>('/demo-bank/authorize', {
        login: form.get('login'),
        password: form.get('password'),
      });
      setAccount(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể đăng nhập.');
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account.approvalCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in insecure context
    }
  };

  return (
    <main className="demobank-shell">
      <div className="demobank-container">
        <div className="demobank-topbar">
          <Link href="/wallet" className="demobank-back">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Ví BravoForest</span>
          </Link>
          <Link href="/family-bank" className="demobank-switch">
            <span>Mở Family Bank</span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        </div>

        <section className="demobank-card">
          <header className="demobank-header">
            <div className="demobank-brand">
              <span className="demobank-mark" aria-hidden="true">
                <Landmark size={20} />
              </span>
              <div>
                <p className="demobank-kicker">DEMO BANK · MÔ PHỎNG LIÊN KẾT</p>
                <h1>Ngân hàng giả lập</h1>
              </div>
            </div>
            <span className="demobank-badge">
              <ShieldCheck size={14} aria-hidden="true" /> Sandbox
            </span>
          </header>

          <p className="demobank-lead">
            Cổng thử nghiệm cấp mã chấp thuận liên kết tài khoản với BravoForest. Mọi số dư và giao dịch tại đây đều là dữ liệu mô phỏng.
          </p>

          {!account ? (
            <form onSubmit={login} className="demobank-form">
              <label className="demobank-field">
                <span>Email ngân hàng</span>
                <input name="login" type="email" required autoComplete="username" placeholder="demo@demobank.local" />
              </label>
              <label className="demobank-field">
                <span>Mật khẩu ngân hàng</span>
                <input name="password" type="password" required autoComplete="current-password" placeholder="Nhập mật khẩu tài khoản Demo Bank" />
              </label>
              {error && <p className="demobank-error" role="alert">{error}</p>}
              <button type="submit" disabled={busy} className="demobank-submit">
                {busy ? 'Đang xác thực…' : 'Đăng nhập và cấp mã liên kết'}
              </button>
            </form>
          ) : (
            <div className="demobank-account">
              <div className="demobank-balance-card">
                <div>
                  <span className="demobank-balance-bank">{account.bankName}</span>
                  <strong>{fmtVnd(account.balanceVnd)}</strong>
                </div>
                <div className="demobank-balance-meta">
                  <span>{account.accountHolderName}</span>
                  <code>{account.accountNumber}</code>
                </div>
              </div>

              <div className="demobank-otp-box">
                <div>
                  <span className="demobank-otp-label">Mã chấp thuận liên kết (10 phút · dùng 1 lần)</span>
                  <strong className="demobank-otp-code">{account.approvalCode}</strong>
                </div>
                <button type="button" onClick={copyCode} className="demobank-copy-btn">
                  {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                  <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
                </button>
                <p>Nhập mã này cùng số tài khoản tại mục Đổi điểm thành tiền ở Ví BravoForest để hoàn tất liên kết.</p>
              </div>

              <div className="demobank-transfers">
                <h3>Tiền nhận từ BravoForest</h3>
                {account.transfers.length === 0 ? (
                  <p className="demobank-empty">Chưa có giao dịch chuyển khoản mô phỏng nào.</p>
                ) : (
                  <div className="demobank-transfer-list">
                    {account.transfers.map((item) => (
                      <article key={item.transfer_reference} className="demobank-transfer-row">
                        <div>
                          <strong>+{fmtVnd(item.amount_vnd)}</strong>
                          <span>{item.transfer_reference}</span>
                        </div>
                        <time>{new Date(item.created_at).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' })}</time>
                      </article>
                    ))}
                  </div>
                )}
              </div>

              <div className="demobank-footer-actions">
                <Link href="/wallet" className="demobank-submit" style={{ textDecoration: 'none' }}>
                  <span>Về Ví BravoForest nhập mã</span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
                <button type="button" onClick={() => setAccount(null)} className="demobank-logout">
                  <LogOut size={15} aria-hidden="true" />
                  <span>Đăng xuất</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
