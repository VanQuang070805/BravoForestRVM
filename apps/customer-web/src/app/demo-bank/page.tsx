'use client';

import { useState, type FormEvent } from 'react';
import { apiPost } from '../../lib/api';

type BankResponse = {
  bankName: string; accountHolderName: string; accountNumber: string;
  approvalCode: string; expiresInSeconds: number; balanceVnd: string;
  transfers: { transfer_reference: string; amount_vnd: string; created_at: string }[];
};

export default function DemoBankPage() {
  const [account, setAccount] = useState<BankResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiPost<BankResponse>('/demo-bank/authorize', {
        login: form.get('login'), password: form.get('password'),
      });
      setAccount(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể đăng nhập.');
    } finally { setBusy(false); }
  };
  return <main style={{ minHeight: '100vh', background: '#eaf2f7', color: '#17324a', padding: '48px 20px', fontFamily: 'Arial, sans-serif' }}>
    <div style={{ maxWidth: 560, margin: 'auto', background: 'white', borderRadius: 20, padding: 32, boxShadow: '0 12px 35px #17324a20' }}>
      <p style={{ color: '#1174a8', fontWeight: 700, letterSpacing: 2 }}>DEMO BANK</p>
      <h1>Ngân hàng giả lập</h1>
      <p>Trang thử nghiệm liên kết tài khoản BravoForest. Không có tiền thật.</p>
      {!account ? <form onSubmit={login} style={{ display: 'grid', gap: 16 }}>
        <label>Email ngân hàng<br /><input name="login" type="email" required autoComplete="username" style={{ width: '100%', padding: 12 }} /></label>
        <label>Mật khẩu ngân hàng<br /><input name="password" type="password" required autoComplete="current-password" style={{ width: '100%', padding: 12 }} /></label>
        {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
        <button disabled={busy} style={{ padding: 14, border: 0, borderRadius: 10, color: 'white', background: '#1174a8', cursor: 'pointer' }}>{busy ? 'Đang xác thực…' : 'Đăng nhập và cấp mã liên kết'}</button>
      </form> : <section>
        <h2>{account.bankName}</h2>
        <p>{account.accountHolderName} · {account.accountNumber}</p>
        <p>Số dư mô phỏng: <strong>{Number(account.balanceVnd).toLocaleString('vi-VN')} ₫</strong></p>
        <div style={{ background: '#e7f6ff', padding: 20, borderRadius: 12 }}>
          <div>Mã chấp thuận liên kết (10 phút, dùng một lần)</div>
          <strong style={{ fontSize: 32, letterSpacing: 6 }}>{account.approvalCode}</strong>
          <p>Nhập mã này và số tài khoản ở app BravoForest để hoàn tất liên kết.</p>
        </div>
        <h3>Tiền nhận từ BravoForest</h3>
        {account.transfers.length === 0 ? <p>Chưa có giao dịch.</p> : account.transfers.map((item) => <p key={item.transfer_reference}>{new Date(item.created_at).toLocaleString('vi-VN')} · +{Number(item.amount_vnd).toLocaleString('vi-VN')} ₫ · {item.transfer_reference}</p>)}
        <button onClick={() => setAccount(null)} style={{ marginTop: 18 }}>Đăng xuất</button>
      </section>}
    </div>
  </main>;
}
