'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiPost } from '../../lib/api';
import styles from './family-bank.module.css';

type Challenge = { challengeId: string; expiresInSeconds: number; points?: number };
type Approval = { accountNumber: string; accountHolderName: string; bankName: string; balanceVnd: string; approvalCode?: string; purpose?: 'LINK' | 'TRANSFER'; directLogin?: boolean;
  digitalOtpConfigured?: boolean; transfers: { transfer_reference: string; amount_vnd: string; created_at: string }[] };

export default function FamilyBankPage() {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [flowToken, setFlowToken] = useState('');
  const [bankLogin, setBankLogin] = useState('');
  const [otpNotice, setOtpNotice] = useState('');
  useEffect(() => {
    try {
      setFlowToken(window.sessionStorage.getItem('bravoforest:family-bank-flow') || '');
      window.sessionStorage.removeItem('bravoforest:family-bank-flow');
    }
    catch { /* Browser storage may be disabled. */ }
  }, []);

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiPost<Challenge | Approval>('/family-bank/login', { login: form.get('login'), password: form.get('password'), ...(flowToken ? { flowToken } : {}) });
      if ('directLogin' in result && result.directLogin) { setBankLogin(String(form.get('login') || '')); setApproval(result); }
      else setChallenge(result as Challenge);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Đăng nhập thất bại.'); }
    finally { setBusy(false); }
  };
  const verify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!challenge) return;
    setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiPost<Approval>('/family-bank/verify-otp', { challengeId: challenge.challengeId, digitalOtp: form.get('digitalOtp') });
      if (result.purpose === 'TRANSFER') returnToApp(result);
      else setApproval(result);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Digital OTP không hợp lệ.'); }
    finally { setBusy(false); }
  };
  const returnToApp = (result: Approval | null = approval) => {
    if (!result?.approvalCode) return;
    window.sessionStorage.removeItem('bravoforest:family-bank-flow');
    window.sessionStorage.setItem(result.purpose === 'TRANSFER' ? 'bravoforest:family-bank-transfer' : 'bravoforest:family-bank-approval', JSON.stringify({
      approvalCode: result.approvalCode, accountNumber: result.accountNumber,
    }));
    window.location.assign('/#cashout-title');
  };
  const setDigitalOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError(''); setOtpNotice('');
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (form.get('newDigitalOtp') !== form.get('confirmDigitalOtp')) { setError('Hai mã Digital OTP chưa khớp.'); setBusy(false); return; }
    try {
      await apiPost('/family-bank/set-digital-otp', { login: bankLogin, password: form.get('password'), newDigitalOtp: form.get('newDigitalOtp') });
      setApproval((current) => current ? { ...current, digitalOtpConfigured: true } : current);
      setOtpNotice('Đã lưu mã Digital OTP. Hãy ghi nhớ mã này để xác thực liên kết và đổi điểm.');
      formElement.reset();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể đặt Digital OTP.'); }
    finally { setBusy(false); }
  };

  return <main className={styles.shell}>
    <aside className={styles.sidebar}>
      <a className={styles.brand} href="/family-bank"><span className={styles.mark}>F</span><span>Family<br /><b>Bank</b></span></a>
      <div className={styles.navTitle}>NGÂN HÀNG SỐ</div>
      <div className={styles.activeNav}>▦ &nbsp; Tổng quan</div>
      <div className={styles.navItem}>⇄ &nbsp; Chuyển tiền</div>
      <div className={styles.navItem}>▤ &nbsp; Lịch sử giao dịch</div>
      <div className={styles.navItem}>◇ &nbsp; Liên kết đối tác</div>
      <div className={styles.sidebarFoot}>Family Bank Demo<br />Môi trường mô phỏng · Không có tiền thật</div>
    </aside>
    <div className={styles.main}>
      <header className={styles.topbar}><span>Ngân hàng cá nhân</span><span className={styles.secure}>● &nbsp; Kết nối bảo mật · Demo</span></header>
      <div className={styles.content}>
        <div className={styles.eyebrow}>FAMILY BANK DIGITAL</div>
        <h1>{approval ? 'Chào mừng trở lại' : 'Xin chào, mời bạn đăng nhập'}</h1>
        <p className={styles.lead}>{flowToken ? 'Xác nhận yêu cầu từ BravoForest bằng tài khoản Family Bank.' : 'Đăng nhập để xem tài khoản Family Bank của bạn.'}</p>
        {!approval && <div className={styles.columns}>
          <section className={styles.panel}>
            <div className={styles.panelHead}><span className={styles.step}>01</span><div><b>Đăng nhập tài khoản</b><small>Tài khoản Family Bank</small></div></div>
            <form onSubmit={login} className={styles.form}>
              <label>Email đăng nhập<input name="login" type="email" required autoComplete="username" placeholder="email@familybank.local" /></label>
              <label>Mật khẩu<input name="password" type="password" required autoComplete="current-password" placeholder="Mật khẩu ngân hàng" /></label>
              {error && <p className={styles.error} role="alert">{error}{flowToken && error.includes('đặt mã Digital OTP') && <> <a href="/family-bank">Mở Family Bank để đặt mã →</a></>}</p>}
              <button disabled={busy}>{busy ? 'Đang kiểm tra…' : 'Đăng nhập Family Bank →'}</button>
            </form>
          </section>
          <section className={styles.infoPanel}>
            <div className={styles.infoIcon}>◆</div><h2>{flowToken ? 'Xác thực yêu cầu BravoForest' : 'Ngân hàng số Family Bank'}</h2>
            <p>{flowToken ? 'Sau khi đăng nhập, bạn sẽ xác thực Digital OTP trong hộp thoại để chấp thuận yêu cầu.' : 'Xem số dư và giao dịch mô phỏng. Khi vào trực tiếp, bạn không cần Digital OTP.'}</p>
          </section>
        </div>}
        {challenge && <div className={styles.modalBackdrop}><div className={styles.otpModal} role="dialog" aria-modal="true" aria-labelledby="otp-title">
          <span className={styles.step}>02</span><h2 id="otp-title">Xác thực Digital OTP</h2>
          <p>Nhập mã Digital OTP 6 chữ số bạn đã đặt tại Family Bank để chấp thuận {challenge.points ? `đổi ${challenge.points.toLocaleString('vi-VN')} điểm từ BravoForest` : 'liên kết với BravoForest'}. Phiên xác thực hết hạn sau 5 phút.</p>
          <form onSubmit={verify} className={styles.form}>
            <label>Mã Digital OTP<input name="digitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" autoFocus placeholder="••••••" /></label>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <button disabled={busy}>{busy ? 'Đang xác thực…' : 'Xác nhận Digital OTP'}</button>
            <button type="button" className={styles.textButton} onClick={() => { setChallenge(null); setError(''); }}>Hủy</button>
          </form>
        </div></div>}
        {approval && <div className={styles.dashboard}>
          <section className={styles.balanceCard}><span>TÀI KHOẢN THANH TOÁN</span><h2>{Number(approval.balanceVnd).toLocaleString('vi-VN')} ₫</h2><p>{approval.accountHolderName} · {approval.accountNumber}</p><span>Family Bank · Tài khoản mô phỏng</span></section>
          {approval.approvalCode && <section className={styles.panel}><h2>Chấp thuận liên kết</h2><p>Family Bank đã xác thực đăng nhập và Digital OTP. Tiếp tục về BravoForest để hoàn tất.</p><button className={styles.primary} onClick={() => returnToApp()}>Quay về BravoForest →</button><small>Mã chấp thuận có hiệu lực 10 phút và chỉ dùng một lần.</small></section>}
          {approval.directLogin && <section className={styles.panel}><h2>Digital OTP</h2><p>{approval.digitalOtpConfigured ? 'Mã Digital OTP đã được thiết lập. Bạn có thể đổi mã tại đây.' : 'Bạn có thể đặt mã Digital OTP 6 chữ số cho các giao dịch ngân hàng mô phỏng.'}</p><form onSubmit={setDigitalOtp} className={styles.form}><label>Mật khẩu Family Bank<input name="password" type="password" required minLength={8} autoComplete="current-password" /></label><label>Mã Digital OTP mới<input name="newDigitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="new-password" /></label><label>Nhập lại mã Digital OTP<input name="confirmDigitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="new-password" /></label>{error && <p className={styles.error} role="alert">{error}</p>}{otpNotice && <p role="status">{otpNotice}</p>}<button disabled={busy}>{busy ? 'Đang lưu…' : approval.digitalOtpConfigured ? 'Đổi mã Digital OTP' : 'Đặt mã Digital OTP'}</button></form></section>}
          <section className={styles.panel}><h2>Giao dịch gần đây</h2>{approval.transfers.length ? approval.transfers.map((item) => <div className={styles.transfer} key={item.transfer_reference}><span>BravoForest<br /><small>{item.transfer_reference}</small></span><b>{Number(item.amount_vnd) > 0 ? '+' : ''}{Number(item.amount_vnd).toLocaleString('vi-VN')} ₫</b></div>) : <p>Chưa có giao dịch mô phỏng.</p>}</section>
        </div>}
        <footer className={styles.footer}>Family Bank là ngân hàng mô phỏng chỉ dùng để kiểm thử · Không kết nối ngân hàng thật.</footer>
      </div>
    </div>
  </main>;
}
