'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  Check,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  History,
  KeyRound,
  LayoutDashboard,
  Link2,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiPost } from '../../lib/api';
import styles from './family-bank.module.css';

type Challenge = { challengeId: string; expiresInSeconds: number; points?: number };
type Transfer = { transfer_reference: string; amount_vnd: string; created_at: string };
type Approval = {
  accountNumber: string;
  accountHolderName: string;
  bankName: string;
  balanceVnd: string;
  approvalCode?: string;
  purpose?: 'LINK' | 'TRANSFER';
  directLogin?: boolean;
  digitalOtpConfigured?: boolean;
  transfers: Transfer[];
};
type TabKey = 'overview' | 'transactions' | 'security' | 'partner';

const DEMO_ACCOUNTS = [
  { label: 'Tài khoản cá nhân (Thịnh)', email: 'thinh.demo@familybank.local', pass: 'FamilyBank2026!', tag: 'OTP: 246810' },
  { label: 'Tài khoản khách mẫu', email: 'customer.demo@familybank.local', pass: 'FamilyCustomer2026!', tag: 'Khách hàng' },
  { label: 'Tài khoản nguồn Treasury (Admin)', email: 'treasury.demo@familybank.local', pass: 'FamilyAdmin2026!', tag: 'OTP: 135790' },
];

const fmtVnd = (value: number | string) => `${Number(value || 0).toLocaleString('vi-VN')} ₫`;
const fmtDate = (value: string) =>
  value ? new Date(value).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : '—';

export default function FamilyBankPage() {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [txFilter, setTxFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');
  const [txSearch, setTxSearch] = useState('');
  const [hideBalance, setHideBalance] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loginInput, setLoginInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [bankLogin, setBankLogin] = useState('');
  const [bankPassword, setBankPassword] = useState('');
  const [flowToken, setFlowToken] = useState('');
  const [error, setError] = useState('');
  const [otpNotice, setOtpNotice] = useState('');
  const [copiedText, setCopiedText] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    try {
      setFlowToken(window.sessionStorage.getItem('bravoforest:family-bank-flow') || '');
    } catch {
      /* Browser storage may be disabled. */
    }
  }, []);

  const copyValue = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(label);
      window.setTimeout(() => setCopiedText(''), 2000);
    } catch {
      /* Clipboard unavailable. */
    }
  };

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await apiPost<Challenge | Approval>('/family-bank/login', {
        login: loginInput.trim(),
        password: passwordInput,
        ...(flowToken ? { flowToken } : {}),
      });
      if ('directLogin' in result && result.directLogin) {
        setBankLogin(loginInput.trim());
        setBankPassword(passwordInput);
        setApproval(result);
        setActiveTab('overview');
      } else {
        setChallenge(result as Challenge);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Đăng nhập thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const refreshAccount = async () => {
    if (!bankLogin || !bankPassword || refreshing) return;
    setRefreshing(true);
    try {
      const result = await apiPost<Approval>('/family-bank/login', {
        login: bankLogin,
        password: bankPassword,
      });
      if (result.directLogin) setApproval(result);
    } catch {
      /* Keep current snapshot on transient error. */
    } finally {
      setRefreshing(false);
    }
  };

  const verify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiPost<Approval>('/family-bank/verify-otp', {
        challengeId: challenge.challengeId,
        digitalOtp: form.get('digitalOtp'),
      });
      if (result.purpose === 'TRANSFER') returnToApp(result);
      else {
        setChallenge(null);
        setApproval(result);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Digital OTP không hợp lệ.');
    } finally {
      setBusy(false);
    }
  };

  const returnToApp = (result: Approval | null = approval) => {
    if (!result?.approvalCode) return;
    try {
      window.sessionStorage.removeItem('bravoforest:family-bank-flow');
      window.sessionStorage.setItem(
        result.purpose === 'TRANSFER' ? 'bravoforest:family-bank-transfer' : 'bravoforest:family-bank-approval',
        JSON.stringify({ approvalCode: result.approvalCode, accountNumber: result.accountNumber }),
      );
    } catch {
      /* Ignore storage error */
    }
    window.location.assign('/wallet#cashout-title');
  };

  const setDigitalOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setOtpNotice('');
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (form.get('newDigitalOtp') !== form.get('confirmDigitalOtp')) {
      setError('Hai mã Digital OTP mới chưa khớp.');
      setBusy(false);
      return;
    }
    try {
      await apiPost('/family-bank/set-digital-otp', {
        login: bankLogin,
        password: form.get('password'),
        ...(approval?.digitalOtpConfigured ? { currentDigitalOtp: form.get('currentDigitalOtp') } : {}),
        newDigitalOtp: form.get('newDigitalOtp'),
      });
      setApproval((current) => (current ? { ...current, digitalOtpConfigured: true } : current));
      setOtpNotice('Đã cập nhật mã Digital OTP thành công. Hãy ghi nhớ mã này khi xác thực giao dịch.');
      formElement.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể đặt Digital OTP.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    setApproval(null);
    setChallenge(null);
    setError('');
    setOtpNotice('');
    setBankLogin('');
    setBankPassword('');
    setPasswordInput('');
    setActiveTab('overview');
  };

  const stats = useMemo(() => {
    const list = approval?.transfers ?? [];
    let totalIn = 0;
    let totalOut = 0;
    for (const item of list) {
      const amt = Number(item.amount_vnd || 0);
      if (amt >= 0) totalIn += amt;
      else totalOut += Math.abs(amt);
    }
    return { totalIn, totalOut, count: list.length };
  }, [approval]);

  const filteredTransfers = useMemo(() => {
    const list = approval?.transfers ?? [];
    const q = txSearch.trim().toLowerCase();
    return list.filter((item) => {
      const amt = Number(item.amount_vnd || 0);
      if (txFilter === 'IN' && amt < 0) return false;
      if (txFilter === 'OUT' && amt >= 0) return false;
      if (q && !String(item.transfer_reference || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [approval, txFilter, txSearch]);

  const navItems: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard; badge?: string }> = [
    { key: 'overview', label: 'Tổng quan', icon: LayoutDashboard },
    { key: 'transactions', label: 'Lịch sử giao dịch', icon: History },
    { key: 'security', label: 'Digital OTP', icon: KeyRound, badge: approval?.digitalOtpConfigured ? 'Bật' : undefined },
    { key: 'partner', label: 'Liên kết BravoForest', icon: Link2 },
  ];

  return (
    <main className={styles.shell}>
      <aside className={styles.sidebar}>
        <a className={styles.brand} href="/family-bank">
          <span className={styles.mark}>FB</span>
          <span className={styles.brandText}>
            <strong>Family Bank</strong>
            <span>Digibank Open API</span>
          </span>
        </a>

        <div className={styles.navTitle}>Ngân hàng số</div>
        <nav className={styles.navList} aria-label="Điều hướng Family Bank">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = approval ? activeTab === item.key : item.key === 'overview';
            return (
              <button
                key={item.key}
                type="button"
                className={`${styles.navButton} ${active ? styles.navButtonActive : ''}`}
                onClick={() => {
                  if (approval) setActiveTab(item.key);
                }}
                disabled={!approval && item.key !== 'overview'}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{item.label}</span>
                {item.badge && <span className={styles.navBadge}>{item.badge}</span>}
              </button>
            );
          })}
        </nav>

        <div className={styles.sidebarFoot}>
          <strong>Môi trường Sandbox Open API</strong>
          Mô phỏng hạch toán sổ cái và chi hộ thời gian thực cho BravoForest. Không phát sinh tiền thật.
        </div>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            <a className={styles.mobileBrand} href="/family-bank">
              <span className={styles.mobileMark}>FB</span>
              <span>Family Bank</span>
            </a>
            <span className={styles.topbarTitle}>
              {approval ? `Xin chào, ${approval.accountHolderName}` : 'Cổng Ngân hàng số Family Bank'}
            </span>
          </div>
          <div className={styles.topbarRight}>
            <span className={styles.securePill}>
              <ShieldCheck size={14} aria-hidden="true" /> Kết nối bảo mật · Sandbox
            </span>
            {approval && (
              <button type="button" className={styles.logoutBtn} onClick={signOut}>
                <LogOut size={15} aria-hidden="true" /> Đăng xuất
              </button>
            )}
          </div>
        </header>

        <div className={styles.content}>
          {!approval ? (
            <>
              <div className={styles.heroHead}>
                <div className={styles.eyebrow}>
                  <Building2 size={14} aria-hidden="true" /> FAMILY BANK DIGITAL BANKING
                </div>
                <h1>Đăng nhập Ngân hàng số</h1>
                <p className={styles.lead}>
                  {flowToken
                    ? 'Xác thực tài khoản Family Bank để chấp thuận yêu cầu liên kết hoặc nhận tiền từ BravoForest.'
                    : 'Kiểm tra số dư, sao kê giao dịch chi hộ theo thời gian thực và quản lý mã bảo mật Digital OTP.'}
                </p>
              </div>

              <div className={styles.loginGrid}>
                <section className={styles.panel}>
                  <div className={styles.panelHead}>
                    <span className={styles.stepBadge}>01</span>
                    <div>
                      <h2>Thông tin đăng nhập</h2>
                      <p>Sử dụng tài khoản Family Bank Sandbox của bạn</p>
                    </div>
                  </div>
                  <form onSubmit={login} className={styles.form}>
                    <label className={styles.field}>
                      Email đăng nhập
                      <input
                        className={styles.input}
                        name="login"
                        type="email"
                        required
                        autoComplete="username"
                        value={loginInput}
                        onChange={(e) => setLoginInput(e.target.value)}
                        placeholder="thinh.demo@familybank.local"
                      />
                    </label>
                    <label className={styles.field}>
                      Mật khẩu ngân hàng
                      <div className={styles.inputWrap}>
                        <input
                          className={styles.input}
                          name="password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={passwordInput}
                          onChange={(e) => setPasswordInput(e.target.value)}
                          placeholder="Nhập mật khẩu ngân hàng"
                          style={{ paddingRight: 44 }}
                        />
                        <button
                          type="button"
                          className={styles.eyeBtn}
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                        >
                          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                        </button>
                      </div>
                    </label>
                    {error && (
                      <p className={styles.errorBox} role="alert">
                        {error}
                      </p>
                    )}
                    <button className={styles.primaryBtn} disabled={busy}>
                      {busy ? 'Đang xác thực…' : <>Đăng nhập Family Bank <ArrowRight size={17} /></>}
                    </button>
                  </form>

                  <div className={styles.demoQuickBox}>
                    <div className={styles.demoQuickTitle}>Chọn nhanh tài khoản kiểm thử Demo</div>
                    <div className={styles.demoPills}>
                      {DEMO_ACCOUNTS.map((acc) => (
                        <button
                          key={acc.email}
                          type="button"
                          className={styles.demoPill}
                          onClick={() => {
                            setLoginInput(acc.email);
                            setPasswordInput(acc.pass);
                            setError('');
                          }}
                        >
                          <div>
                            <strong>{acc.label}</strong>
                            <small>{acc.email}</small>
                          </div>
                          <span className={styles.demoTag}>{acc.tag}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className={styles.infoCard}>
                  <span className={styles.mark}>FB</span>
                  <h2>Hạ tầng Open Banking cho BravoForest</h2>
                  <p>
                    Family Bank mô phỏng chuẩn kết nối Open API chi hộ 24/7 giúp kiểm chứng toàn bộ chu trình từ đổi điểm thưởng đến hạch toán sổ cái ngân hàng.
                  </p>
                  <div className={styles.featureList}>
                    <div className={styles.featureItem}>
                      <CreditCard size={18} color="#38bdf8" />
                      <div>
                        <strong>Hạch toán tức thời 24/7</strong>
                        <span>Tự động ghi nợ tài khoản nguồn quản trị và ghi có sang tài khoản khách hàng.</span>
                      </div>
                    </div>
                    <div className={styles.featureItem}>
                      <ShieldCheck size={18} color="#34d399" />
                      <div>
                        <strong>Bảo vệ 2 lớp với Digital OTP</strong>
                        <span>Mã bảo mật 6 chữ số được băm an toàn, bảo vệ mọi thay đổi nhạy cảm.</span>
                      </div>
                    </div>
                    <div className={styles.featureItem}>
                      <History size={18} color="#fbbf24" />
                      <div>
                        <strong>Sao kê đối soát minh bạch</strong>
                        <span>Mỗi giao dịch mang mã tham chiếu duy nhất để đối chiếu với ví điểm BravoForest.</span>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            </>
          ) : (
            <>
              {activeTab === 'overview' && (
                <div className={styles.dashboardGrid}>
                  <div>
                    <section className={styles.virtualCard}>
                      <div className={styles.cardTop}>
                        <span className={styles.cardType}>TÀI KHOẢN THANH TOÁN · PLATINUM</span>
                        <div className={styles.cardActionsTop}>
                          <button
                            type="button"
                            className={styles.cardIconBtn}
                            onClick={() => setHideBalance((v) => !v)}
                          >
                            {hideBalance ? <Eye size={14} /> : <EyeOff size={14} />}
                            {hideBalance ? 'Hiện số dư' : 'Ẩn số dư'}
                          </button>
                          <button
                            type="button"
                            className={styles.cardIconBtn}
                            onClick={() => void refreshAccount()}
                            disabled={refreshing}
                          >
                            <RefreshCw size={14} />
                            {refreshing ? 'Đang tải…' : 'Làm mới'}
                          </button>
                        </div>
                      </div>

                      <div className={styles.balanceLabel}>Số dư khả dụng</div>
                      <div className={styles.balanceValue}>
                        {hideBalance ? '•••••••• ₫' : fmtVnd(approval.balanceVnd)}
                      </div>

                      <div className={styles.cardBottom}>
                        <div className={styles.cardMetaGroup}>
                          <div className={styles.cardMeta}>
                            <small>Số tài khoản</small>
                            <strong>{approval.accountNumber}</strong>
                          </div>
                          <div className={styles.cardMeta}>
                            <small>Chủ tài khoản</small>
                            <strong>{approval.accountHolderName}</strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          className={styles.copyChip}
                          onClick={() => void copyValue('stk', approval.accountNumber)}
                        >
                          {copiedText === 'stk' ? <Check size={14} /> : <Copy size={14} />}
                          {copiedText === 'stk' ? 'Đã chép STK' : 'Sao chép STK'}
                        </button>
                      </div>
                    </section>

                    <div className={styles.quickActions}>
                      <button type="button" className={styles.quickAction} onClick={() => void copyValue('stk', approval.accountNumber)}>
                        <span className={styles.quickActionIcon}><Copy size={18} /></span>
                        <span>{copiedText === 'stk' ? 'Đã chép STK' : 'Sao chép STK'}</span>
                      </button>
                      <button type="button" className={styles.quickAction} onClick={() => setActiveTab('transactions')}>
                        <span className={styles.quickActionIcon}><History size={18} /></span>
                        <span>Sao kê giao dịch</span>
                      </button>
                      <button type="button" className={styles.quickAction} onClick={() => setActiveTab('security')}>
                        <span className={styles.quickActionIcon}><KeyRound size={18} /></span>
                        <span>Digital OTP</span>
                      </button>
                      <a className={styles.quickAction} href="/wallet#cashout-title">
                        <span className={styles.quickActionIcon}><ArrowUpRight size={18} /></span>
                        <span>Ví BravoForest</span>
                      </a>
                    </div>

                    <div className={styles.statsRow}>
                      <div className={styles.statCard}>
                        <span>Tiền nhận vào</span>
                        <strong style={{ color: '#059669' }}>+{fmtVnd(stats.totalIn)}</strong>
                      </div>
                      <div className={styles.statCard}>
                        <span>Tiền chi ra</span>
                        <strong style={{ color: '#dc2626' }}>-{fmtVnd(stats.totalOut)}</strong>
                      </div>
                      <div className={styles.statCard}>
                        <span>Bảo mật Digital OTP</span>
                        <strong style={{ color: approval.digitalOtpConfigured ? '#059669' : '#d97706' }}>
                          {approval.digitalOtpConfigured ? 'Đã kích hoạt' : 'Chưa thiết lập'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <section className={styles.panel}>
                    <div className={styles.txHeader}>
                      <h2>Giao dịch gần đây</h2>
                      <button type="button" className={styles.filterChip} onClick={() => setActiveTab('transactions')}>
                        Xem tất cả ({stats.count})
                      </button>
                    </div>
                    {approval.approvalCode && (
                      <div className={styles.successBox} style={{ marginBottom: 16 }}>
                        Đã xác thực thành công.{' '}
                        <button type="button" className={styles.primaryBtn} style={{ marginTop: 10 }} onClick={() => returnToApp()}>
                          Quay về BravoForest →
                        </button>
                      </div>
                    )}
                    {approval.transfers.length === 0 ? (
                      <p className={styles.lead}>Chưa có giao dịch nào phát sinh. Hãy đổi điểm từ Ví BravoForest để kiểm thử nhận tiền tức thời.</p>
                    ) : (
                      <div className={styles.txList}>
                        {approval.transfers.slice(0, 6).map((item) => {
                          const amt = Number(item.amount_vnd || 0);
                          const isPositive = amt >= 0;
                          return (
                            <div className={styles.txRow} key={item.transfer_reference}>
                              <div className={styles.txLeft}>
                                <span className={isPositive ? styles.txIconIn : styles.txIconOut}>
                                  {isPositive ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}
                                </span>
                                <div className={styles.txInfo}>
                                  <strong>{isPositive ? 'Nhận tiền từ BravoForest' : 'Chi trả yêu cầu đổi điểm'}</strong>
                                  <small>{fmtDate(item.created_at)} · {item.transfer_reference}</small>
                                </div>
                              </div>
                              <span className={isPositive ? styles.txAmountIn : styles.txAmountOut}>
                                {isPositive ? '+' : ''}{fmtVnd(amt)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {activeTab === 'transactions' && (
                <section className={styles.panel}>
                  <div className={styles.txHeader}>
                    <div>
                      <h2>Sao kê lịch sử giao dịch</h2>
                      <p style={{ margin: '4px 0 0', color: '#647a93', fontSize: 13 }}>
                        Hiển thị tối đa 20 giao dịch gần nhất trên sổ cái Family Bank
                      </p>
                    </div>
                    <div className={styles.filterRow}>
                      {(['ALL', 'IN', 'OUT'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`${styles.filterChip} ${txFilter === mode ? styles.filterChipActive : ''}`}
                          onClick={() => setTxFilter(mode)}
                        >
                          {mode === 'ALL' ? 'Tất cả' : mode === 'IN' ? 'Tiền vào (+)' : 'Tiền ra (-)'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginBottom: 16 }}>
                    <input
                      className={styles.input}
                      type="search"
                      placeholder="Tìm theo mã tham chiếu giao dịch (VD: SIM-ADMIN-...)"
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                    />
                  </div>
                  {filteredTransfers.length === 0 ? (
                    <p className={styles.lead}>Không tìm thấy giao dịch phù hợp bộ lọc hiện tại.</p>
                  ) : (
                    <div className={styles.txList}>
                      {filteredTransfers.map((item) => {
                        const amt = Number(item.amount_vnd || 0);
                        const isPositive = amt >= 0;
                        return (
                          <div className={styles.txRow} key={item.transfer_reference}>
                            <div className={styles.txLeft}>
                              <span className={isPositive ? styles.txIconIn : styles.txIconOut}>
                                {isPositive ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}
                              </span>
                              <div className={styles.txInfo}>
                                <strong>{isPositive ? 'Nhận tiền từ BravoForest' : 'Chi trả đổi điểm thưởng'}</strong>
                                <small>{fmtDate(item.created_at)} · Mã tham chiếu: {item.transfer_reference}</small>
                              </div>
                            </div>
                            <span className={isPositive ? styles.txAmountIn : styles.txAmountOut}>
                              {isPositive ? '+' : ''}{fmtVnd(amt)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {activeTab === 'security' && (
                <section className={styles.panel} style={{ maxWidth: 620 }}>
                  <div className={styles.panelHead}>
                    <span className={styles.stepBadge}><KeyRound size={20} /></span>
                    <div>
                      <h2>Quản lý mã Digital OTP</h2>
                      <p>
                        {approval.digitalOtpConfigured
                          ? 'Mã Digital OTP đang hoạt động. Nhập mật khẩu và mã OTP hiện tại để đổi mã mới.'
                          : 'Thiết lập mã Digital OTP 6 chữ số để xác thực các giao dịch ngân hàng.'}
                      </p>
                    </div>
                  </div>
                  <form onSubmit={setDigitalOtp} className={styles.form}>
                    <label className={styles.field}>
                      Mật khẩu Family Bank
                      <input className={styles.input} name="password" type="password" required minLength={8} autoComplete="current-password" />
                    </label>
                    {approval.digitalOtpConfigured && (
                      <label className={styles.field}>
                        Mã Digital OTP hiện tại (6 chữ số)
                        <input className={styles.input} name="currentDigitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" placeholder="••••••" />
                      </label>
                    )}
                    <label className={styles.field}>
                      Mã Digital OTP mới (6 chữ số)
                      <input className={styles.input} name="newDigitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="new-password" placeholder="••••••" />
                    </label>
                    <label className={styles.field}>
                      Nhập lại mã Digital OTP mới
                      <input className={styles.input} name="confirmDigitalOtp" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="new-password" placeholder="••••••" />
                    </label>
                    {error && <p className={styles.errorBox} role="alert">{error}</p>}
                    {otpNotice && <p className={styles.successBox} role="status">{otpNotice}</p>}
                    <button className={styles.primaryBtn} disabled={busy}>
                      {busy ? 'Đang lưu…' : approval.digitalOtpConfigured ? 'Cập nhật Digital OTP' : 'Kích hoạt Digital OTP'}
                    </button>
                  </form>
                </section>
              )}

              {activeTab === 'partner' && (
                <section className={styles.panel} style={{ maxWidth: 680 }}>
                  <div className={styles.panelHead}>
                    <span className={styles.stepBadge}><Link2 size={20} /></span>
                    <div>
                      <h2>Liên kết nhận tiền từ BravoForest</h2>
                      <p>Sao chép chính xác thông tin dưới đây vào mục Đổi điểm thành tiền trên Ví BravoForest</p>
                    </div>
                  </div>
                  <div className={styles.partnerBox}>
                    <div className={styles.partnerRow}>
                      <span>Ngân hàng</span>
                      <strong>{approval.bankName}</strong>
                    </div>
                    <div className={styles.partnerRow}>
                      <span>Số tài khoản</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong>{approval.accountNumber}</strong>
                        <button type="button" className={styles.filterChip} onClick={() => void copyValue('p-stk', approval.accountNumber)}>
                          {copiedText === 'p-stk' ? 'Đã chép' : 'Chép'}
                        </button>
                      </div>
                    </div>
                    <div className={styles.partnerRow}>
                      <span>Tên chủ tài khoản</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong>{approval.accountHolderName}</strong>
                        <button type="button" className={styles.filterChip} onClick={() => void copyValue('p-name', approval.accountHolderName)}>
                          {copiedText === 'p-name' ? 'Đã chép' : 'Chép'}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <a href="/wallet#cashout-title" className={styles.primaryBtn} style={{ flex: 1 }}>
                      Mở Ví BravoForest để đổi điểm <ArrowRight size={16} />
                    </a>
                    <button type="button" className={styles.secondaryBtn} onClick={() => setActiveTab('overview')}>
                      Về tổng quan
                    </button>
                  </div>
                </section>
              )}
            </>
          )}

          {challenge && (
            <div className={styles.modalBackdrop}>
              <div className={styles.otpModal} role="dialog" aria-modal="true" aria-labelledby="otp-title">
                <span className={styles.stepBadge}>02</span>
                <h2 id="otp-title">Xác thực Digital OTP</h2>
                <p>
                  Nhập mã Digital OTP 6 chữ số để chấp thuận{' '}
                  {challenge.points ? `đổi ${challenge.points.toLocaleString('vi-VN')} điểm từ BravoForest` : 'liên kết tài khoản với BravoForest'}.
                </p>
                <form onSubmit={verify} className={styles.form}>
                  <label className={styles.field}>
                    Mã Digital OTP
                    <input
                      className={styles.input}
                      name="digitalOtp"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      minLength={6}
                      maxLength={6}
                      required
                      autoComplete="one-time-code"
                      autoFocus
                      placeholder="••••••"
                    />
                  </label>
                  {error && <p className={styles.errorBox} role="alert">{error}</p>}
                  <button className={styles.primaryBtn} disabled={busy}>
                    {busy ? 'Đang xác thực…' : 'Xác nhận Digital OTP'}
                  </button>
                  <button
                    type="button"
                    className={styles.textBtn}
                    onClick={() => {
                      setChallenge(null);
                      setError('');
                    }}
                  >
                    Hủy giao dịch
                  </button>
                </form>
              </div>
            </div>
          )}

          <footer className={styles.footer}>
            Family Bank Digital · Ngân hàng mô phỏng Open API dùng cho kiểm thử &amp; trình diễn BravoForest · Không phát sinh tiền thật.
          </footer>
        </div>
      </div>

      {approval && (
        <nav className={styles.mobileNav} aria-label="Điều hướng di động Family Bank">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`${styles.mobileNavBtn} ${active ? styles.mobileNavBtnActive : ''}`}
                onClick={() => setActiveTab(item.key)}
              >
                <Icon size={19} aria-hidden="true" />
                <span>{item.key === 'transactions' ? 'Lịch sử' : item.key === 'partner' ? 'Liên kết' : item.label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </main>
  );
}
