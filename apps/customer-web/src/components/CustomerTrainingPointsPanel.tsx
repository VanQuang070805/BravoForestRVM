'use client';

import { useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Clock3, GraduationCap, ShieldCheck } from 'lucide-react';
import { apiPost, createIdempotencyKey } from '../lib/api';
import { rowsFrom, useApi } from '../lib/use-api';

type Policy = {
  enabled?: boolean;
  configured?: boolean;
  pointsPerStep?: number | null;
  trainingPointsPerStep?: number | null;
  minPoints?: number | null;
  maxPointsPerRequest?: number | null;
  maxPointsPerDay?: number | null;
  version?: number;
};
type Row = Record<string, any>;

const fmtNumber = (value: number | string) => Number(value || 0).toLocaleString('vi-VN');
const fmtTraining = (value: number | string) => Number(value || 0).toLocaleString('vi-VN', { maximumFractionDigits: 4 });
const dateLabel = (value: unknown) => value ? new Date(String(value)).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const statusLabel: Record<string, string> = {
  PENDING_REVIEW: 'Đang chờ duyệt', APPROVED: 'Đã duyệt', COMPLETED: 'Đã ghi nhận',
  REJECTED: 'Đã từ chối · đã hoàn điểm', FAILED: 'Ghi nhận lỗi · đã hoàn điểm',
};

export function CustomerTrainingPointsPanel({ pointsBalance, onSubmitted }: { pointsBalance: number | null; onSubmitted: () => void }) {
  const policyQuery = useApi<Policy>('/training-points/policy');
  const [page, setPage] = useState(1);
  const requestsQuery = useApi<unknown>(`/training-points?page=${page}&pageSize=5`);
  const requests = rowsFrom<Row>(requestsQuery.data);
  const pageInfo = requestsQuery.data && typeof requestsQuery.data === 'object' ? requestsQuery.data as Row : {};
  const policy = policyQuery.data;
  const [points, setPoints] = useState('');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const pointsPerStep = Number(policy?.pointsPerStep || 0);
  const trainingPointsPerStep = Number(policy?.trainingPointsPerStep || 0);
  const trainingPoints = useMemo(() => {
    const value = Number(points);
    return value > 0 && pointsPerStep > 0 && value % pointsPerStep === 0
      ? (value / pointsPerStep) * trainingPointsPerStep : 0;
  }, [points, pointsPerStep, trainingPointsPerStep]);

  const quickPointOptions = useMemo(() => {
    const min = Number(policy?.minPoints || 0);
    const max = Math.min(Number(policy?.maxPointsPerRequest || 0), pointsBalance ?? 0);
    if (!pointsPerStep || max < min) return [];
    const presets = [100, 500, 1000, 2000, 5000];
    return presets.filter((value) => value >= min && value <= max && value % pointsPerStep === 0).slice(0, 5);
  }, [policy?.minPoints, policy?.maxPointsPerRequest, pointsBalance, pointsPerStep]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;
    setNotice(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const numericPoints = Number(form.get('points'));
    if (!policy?.enabled || !policy.configured) return;
    if (!Number.isSafeInteger(numericPoints) || numericPoints < Number(policy.minPoints) || numericPoints > Number(policy.maxPointsPerRequest) || numericPoints % pointsPerStep !== 0) {
      setNotice({ kind: 'error', text: 'Số điểm chưa đúng giới hạn hoặc bước quy đổi.' });
      return;
    }
    if (pointsBalance === null || numericPoints > pointsBalance) {
      setNotice({ kind: 'error', text: 'Số dư điểm hiện tại không đủ.' });
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      await apiPost('/training-points', {
        points: numericPoints,
        policyVersion: policy.version,
        idempotencyKey: idempotencyKeyRef.current ?? (idempotencyKeyRef.current = createIdempotencyKey()),
        studentName: String(form.get('studentName') ?? '').trim(),
        studentCode: String(form.get('studentCode') ?? '').trim(),
        courseCode: String(form.get('courseCode') ?? '').trim(),
        currentPassword: form.get('currentPassword'),
      });
      setNotice({ kind: 'success', text: 'Đã đổi điểm và yêu cầu được duyệt tự động. Nhà trường sẽ tiếp tục ghi nhận điểm chuyên cần.' });
      idempotencyKeyRef.current = null;
      setPoints('');
      formElement.reset();
      requestsQuery.refresh();
      window.dispatchEvent(new Event('bravoforest:wallet-updated'));
      onSubmitted();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Không thể gửi yêu cầu lúc này.' });
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="customer-cashout" aria-labelledby="training-points-title">
      <div className="customer-cashout-heading">
        <div>
          <p className="customer-cashout-kicker">TỪ HÀNH ĐỘNG XANH ĐẾN THÀNH TÍCH SINH VIÊN</p>
          <h2 id="training-points-title">Đổi điểm chuyên cần</h2>
          <p className="customer-cashout-lead">Quy đổi điểm BravoForest và gửi thông tin để nhà trường ghi nhận.</p>
        </div>
        <span className="customer-cashout-secure"><ShieldCheck size={16} aria-hidden="true" /> Thông tin sinh viên chỉ dùng để xét duyệt</span>
      </div>

      <div className="customer-cashout-grid">
        {policyQuery.loading ? (
          <div className="cashout-state" role="status"><span className="cashout-skeleton" />Đang tải chính sách đổi điểm…</div>
        ) : policyQuery.error ? (
          <div className="cashout-state is-error" role="alert">Không tải được chính sách điểm chuyên cần.</div>
        ) : !policy?.enabled || !policy.configured ? (
          <div className="cashout-state" role="status"><Clock3 size={19} aria-hidden="true" /><div><strong>Tính năng đang tạm dừng</strong><span>Admin cần cấu hình tỷ lệ trước khi mở cho sinh viên.</span></div></div>
        ) : (
          <form className="cashout-form" onSubmit={submit} onChange={(event) => {
            const target = event.target;
            if (target instanceof HTMLInputElement && ['points', 'studentName', 'studentCode', 'courseCode'].includes(target.name)) idempotencyKeyRef.current = null;
          }}>
            <div className="cashout-rate-line"><span>Tỷ lệ hiện tại</span><strong>{fmtNumber(policy.pointsPerStep!)} điểm <ArrowRight size={14} aria-hidden="true" /> {fmtTraining(policy.trainingPointsPerStep!)} điểm chuyên cần</strong></div>
            <label className="cashout-field">
              <span>Số điểm BravoForest muốn đổi</span>
              <input name="points" type="number" inputMode="numeric" required min={policy.minPoints!} max={Math.max(Number(policy.minPoints), Math.min(Number(policy.maxPointsPerRequest), pointsBalance ?? 0))} step={pointsPerStep} value={points} onChange={(event) => setPoints(event.target.value)} placeholder={`Tối thiểu ${fmtNumber(policy.minPoints!)} điểm`} />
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
                      }}
                    >
                      {fmtNumber(option)} điểm
                    </button>
                  ))}
                </div>
              )}
              <small>Tối đa {fmtNumber(policy.maxPointsPerRequest!)} điểm/lần · {fmtNumber(policy.maxPointsPerDay!)} điểm/ngày</small>
            </label>
            <div className="cashout-preview" aria-live="polite"><span>Điểm chuyên cần dự kiến</span><strong>{trainingPoints > 0 ? fmtTraining(trainingPoints) : '—'}</strong><small>Kết quả hỗ trợ tối đa 4 chữ số thập phân.</small></div>
            <label className="cashout-field"><span>Họ và tên sinh viên</span><input name="studentName" required minLength={2} maxLength={120} autoComplete="name" placeholder="Nguyễn Văn An" /></label>
            <div className="cashout-field-grid">
              <label className="cashout-field"><span>Mã sinh viên</span><input name="studentCode" required minLength={2} maxLength={50} pattern="[A-Za-z0-9._-]{2,50}" autoCapitalize="characters" placeholder="PH12345" /></label>
              <label className="cashout-field"><span>Mã môn học</span><input name="courseCode" required minLength={2} maxLength={50} pattern="[A-Za-z0-9._/-]{2,50}" autoCapitalize="characters" placeholder="MKT101" /></label>
            </div>
            <label className="cashout-field"><span>Xác nhận bằng mật khẩu hiện tại</span><input name="currentPassword" type="password" required minLength={8} maxLength={72} autoComplete="current-password" placeholder="Mật khẩu tài khoản BravoForest" /></label>
            <label className="cashout-consent"><input name="acceptPolicy" type="checkbox" required /><span>Tôi xác nhận thông tin sinh viên và mã môn học là chính xác. Điểm sẽ được trừ khi gửi; nếu yêu cầu bị từ chối hoặc ghi nhận thất bại, điểm sẽ được hoàn vào ví.</span></label>
            {notice && <p className={`cashout-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
            <button className="cashout-submit" type="submit" disabled={busy || !trainingPoints || pointsBalance === null || Number(points) > pointsBalance}>{busy ? 'Đang gửi yêu cầu…' : <>Gửi yêu cầu đổi điểm chuyên cần <ArrowRight size={16} aria-hidden="true" /></>}</button>
          </form>
        )}

        <div className="cashout-history">
          <div className="cashout-history-title"><div><GraduationCap size={18} aria-hidden="true" /><h3>Lịch sử yêu cầu</h3></div><span>{Number(pageInfo.total || 0).toLocaleString('vi-VN')}</span></div>
          {requestsQuery.loading ? <div className="cashout-empty">Đang tải lịch sử…</div> : requestsQuery.error ? <div className="cashout-empty is-error">Không tải được lịch sử.</div> : requests.length === 0 ? (
            <div className="cashout-empty"><Check size={19} aria-hidden="true" /><strong>Chưa có yêu cầu nào</strong><span>Các lần đổi điểm chuyên cần sẽ xuất hiện tại đây.</span></div>
          ) : <div className="cashout-history-list">{requests.map((request) => {
            const status = String(request.status || '');
            return <article className="cashout-history-row" key={request.training_redemption_id}>
              <div className="cashout-history-row-top"><strong>{fmtTraining(request.training_points)} điểm chuyên cần</strong><span className={`cashout-status ${status.toLowerCase()}`}>{statusLabel[status] || status}</span></div>
              <p>{fmtNumber(request.points)} điểm · {String(request.student_code)} · {String(request.course_code)}</p>
              <time>{dateLabel(request.created_at)}</time>
              {request.decision_reason && <small className="cashout-history-reason">{String(request.decision_reason)}</small>}
              {request.completion_reference && <small className="cashout-history-reason">Mã xác nhận: {String(request.completion_reference)}</small>}
            </article>;
          })}</div>}
          <div className="cashout-pagination"><button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1 || requestsQuery.loading}>Trước</button><span>{page} / {Math.max(1, Number(pageInfo.totalPages || 1))}</span><button type="button" onClick={() => setPage((value) => value + 1)} disabled={page >= Number(pageInfo.totalPages || 1) || requestsQuery.loading}>Tiếp</button></div>
        </div>
      </div>
    </section>
  );
}
