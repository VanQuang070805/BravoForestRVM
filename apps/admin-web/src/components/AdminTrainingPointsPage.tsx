'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PageTitle } from '@bravoforest/ui';
import { apiGet, apiPatch, apiPost } from '../lib/api';
import { rowsFrom, useApi } from '../lib/use-api';
import GlideSelect from './react-bits/GlideSelect';

type Row = Record<string, any>;
type Policy = {
  enabled?: boolean; configured?: boolean; pointsPerStep?: number | null;
  trainingPointsPerStep?: number | null; minPoints?: number | null;
  maxPointsPerRequest?: number | null; maxPointsPerDay?: number | null; version?: number;
};
const statusNames: Record<string, string> = {
  PENDING_REVIEW: 'Chờ duyệt', APPROVED: 'Đã duyệt', COMPLETED: 'Đã ghi nhận',
  REJECTED: 'Từ chối · đã hoàn điểm', FAILED: 'Lỗi · đã hoàn điểm',
};
const number = (value: number | string) => Number(value || 0).toLocaleString('vi-VN');
const training = (value: number | string) => Number(value || 0).toLocaleString('vi-VN', { maximumFractionDigits: 4 });
const date = (value: unknown) => value ? new Date(String(value)).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export function AdminTrainingPointsPage() {
  const policyQuery = useApi<Policy>('/admin/training-points/policy');
  const [enabled, setEnabled] = useState(false);
  const [pointsPerStep, setPointsPerStep] = useState('');
  const [trainingPointsPerStep, setTrainingPointsPerStep] = useState('');
  const [minPoints, setMinPoints] = useState('');
  const [maxPointsPerRequest, setMaxPointsPerRequest] = useState('');
  const [maxPointsPerDay, setMaxPointsPerDay] = useState('');
  const [policyBusy, setPolicyBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Row | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const value = policyQuery.data;
    if (!value) return;
    setEnabled(Boolean(value.enabled));
    setPointsPerStep(value.pointsPerStep ? String(value.pointsPerStep) : '');
    setTrainingPointsPerStep(value.trainingPointsPerStep ? String(value.trainingPointsPerStep) : '');
    setMinPoints(value.minPoints ? String(value.minPoints) : '');
    setMaxPointsPerRequest(value.maxPointsPerRequest ? String(value.maxPointsPerRequest) : '');
    setMaxPointsPerDay(value.maxPointsPerDay ? String(value.maxPointsPerDay) : '');
  }, [policyQuery.data]);
  useEffect(() => { const timer = window.setTimeout(() => setSearchTerm(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => setPage(1), [searchTerm, status]);

  const query = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (searchTerm) params.set('search', searchTerm);
    if (status) params.set('status', status);
    return `/admin/training-points?${params.toString()}`;
  }, [page, searchTerm, status]);
  const requestsQuery = useApi<unknown>(query);
  const requests = rowsFrom<Row>(requestsQuery.data);
  const pageInfo = requestsQuery.data && typeof requestsQuery.data === 'object' ? requestsQuery.data as Row : {};

  const savePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setNotice(null); setPolicyBusy(true);
    try {
      const parse = (value: string) => value.trim() ? Number(value) : null;
      await apiPatch('/admin/training-points/policy', {
        enabled, pointsPerStep: parse(pointsPerStep), trainingPointsPerStep: parse(trainingPointsPerStep),
        minPoints: parse(minPoints), maxPointsPerRequest: parse(maxPointsPerRequest), maxPointsPerDay: parse(maxPointsPerDay),
      });
      setNotice({ type: 'success', text: 'Đã lưu chính sách. Tỷ lệ mới chỉ áp dụng cho yêu cầu mới.' });
      policyQuery.refresh();
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Không thể lưu chính sách.' }); }
    finally { setPolicyBusy(false); }
  };

  const fetchDetail = async (id: string) => {
    setDetailBusy(true);
    try { setSelected(await apiGet<Row>(`/admin/training-points/${encodeURIComponent(id)}`)); }
    catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Không tải được chi tiết.' }); }
    finally { setDetailBusy(false); }
  };
  const openDetail = async (id: string) => {
    if (String(selected?.trainingRedemptionId) === id) { setSelected(null); return; }
    setNotice(null); await fetchDetail(id);
  };
  const exportCsv = async () => {
    setNotice(null); setExportBusy(true);
    try {
      const params = new URLSearchParams();
      if (searchTerm) params.set('search', searchTerm);
      if (status) params.set('status', status);
      const data = await apiGet<{ items?: Row[]; limited?: boolean }>(`/admin/training-points/export?${params.toString()}`);
      const rows = Array.isArray(data.items) ? data.items : [];
      const csvCell = (value: unknown) => {
        const raw = String(value ?? '');
        const safe = /^[\s]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const headers = ['Mã yêu cầu', 'Họ tên sinh viên', 'Mã sinh viên', 'Mã môn học', 'Điểm BravoForest', 'Điểm chuyên cần', 'Tên tài khoản', 'Email', 'Ngày gửi'];
      const csvDate = (value: unknown) => value
        ? new Date(String(value)).toLocaleString('vi-VN', {
          day: '2-digit', month: '2-digit', year: 'numeric',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        })
        : '';
      const lines = rows.map((row) => [
        row.training_redemption_id, row.student_name, row.student_code, row.course_code, row.points,
        row.training_points, row.account_name, row.email, csvDate(row.created_at),
      ].map(csvCell).join(';'));
      const blob = new Blob([
        '\uFEFF',
        ['sep=;', headers.map(csvCell).join(';'), ...lines].join('\r\n'),
      ], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `BravoForest_DiemChuyenCan_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
      setNotice({ type: 'success', text: `Đã xuất ${rows.length.toLocaleString('vi-VN')} yêu cầu ra CSV${data.limited ? ' (đã đạt giới hạn 50.000 dòng)' : ''}.` });
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Không thể xuất file CSV.' }); }
    finally { setExportBusy(false); }
  };
  const mutate = async (event: FormEvent<HTMLFormElement>, action: 'approve' | 'reject' | 'complete' | 'failed') => {
    event.preventDefault(); if (!selected || detailBusy) return; setDetailBusy(true); setNotice(null);
    const form = new FormData(event.currentTarget);
    try {
      const base = `/admin/training-points/${encodeURIComponent(String(selected.trainingRedemptionId))}`;
      if (action === 'approve') await apiPost(`${base}/approve`);
      if (action === 'reject') await apiPost(`${base}/reject`, { reason: String(form.get('reason') ?? '').trim() });
      if (action === 'complete') await apiPost(`${base}/complete`, { completionReference: String(form.get('completionReference') ?? '').trim() });
      if (action === 'failed') await apiPost(`${base}/failed`, { reason: String(form.get('failureReason') ?? '').trim() });
      setNotice({ type: 'success', text: action === 'complete' ? 'Đã ghi nhận hoàn tất điểm chuyên cần.' : action === 'approve' ? 'Đã duyệt yêu cầu.' : 'Đã cập nhật và hoàn điểm BravoForest.' });
      requestsQuery.refresh(); await fetchDetail(String(selected.trainingRedemptionId));
    } catch (error) { setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Không thể cập nhật yêu cầu.' }); }
    finally { setDetailBusy(false); }
  };

  return <div className="admin-cashout-page">
    <PageTitle title="Đổi điểm chuyên cần" description="Cấu hình tỷ lệ thập phân và xét duyệt thông tin sinh viên theo môn học." />
    {notice && <div className={`admin-cashout-notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.text}</div>}

    <section className="admin-cashout-policy" aria-labelledby="training-policy-title">
      <div className="admin-cashout-section-head"><div><h2 id="training-policy-title">Chính sách quy đổi</h2><p>Điểm chuyên cần mỗi bậc cho phép tối đa 4 chữ số thập phân.</p></div><span className={`admin-cashout-toggle-label ${enabled ? 'on' : ''}`}>{enabled ? 'Đang bật' : 'Đang tắt'}</span></div>
      {policyQuery.loading ? <p className="admin-cashout-muted">Đang tải cấu hình…</p> : policyQuery.error ? <p className="admin-cashout-error">{policyQuery.error}</p> : <form onSubmit={savePolicy}>
        <div className="admin-cashout-fields">
          <label><span>Điểm BravoForest mỗi bậc</span><input type="number" min="1" max="1000000000" step="1" value={pointsPerStep} onChange={(event) => setPointsPerStep(event.target.value)} placeholder="Ví dụ: 100" /></label>
          <label><span>Điểm chuyên cần mỗi bậc</span><input type="number" min="0.0001" max="1000000" step="0.0001" value={trainingPointsPerStep} onChange={(event) => setTrainingPointsPerStep(event.target.value)} placeholder="Ví dụ: 0,5" /></label>
          <label><span>Tối thiểu mỗi lần (điểm)</span><input type="number" min="1" step="1" value={minPoints} onChange={(event) => setMinPoints(event.target.value)} /></label>
          <label><span>Tối đa mỗi lần (điểm)</span><input type="number" min="1" step="1" value={maxPointsPerRequest} onChange={(event) => setMaxPointsPerRequest(event.target.value)} /></label>
          <label><span>Hạn mức mỗi ngày (điểm)</span><input type="number" min="1" step="1" value={maxPointsPerDay} onChange={(event) => setMaxPointsPerDay(event.target.value)} /></label>
          <label className="admin-cashout-switch"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>Mở chức năng cho khách hàng</span></label>
        </div>
        <p className="admin-cashout-hint">Các hạn mức phải chia hết cho điểm mỗi bậc. Yêu cầu mới được duyệt tự động; admin xác nhận sau khi nhà trường ghi nhận.</p>
        <div className="admin-cashout-policy-footer"><span>{policyQuery.data?.version ? `Phiên bản ${policyQuery.data.version}` : 'Chưa có chính sách lưu'}</span><button type="submit" className="button button-dark" disabled={policyBusy || policyQuery.loading}>{policyBusy ? 'Đang lưu…' : 'Lưu chính sách'}</button></div>
      </form>}
    </section>

    <div className="admin-cashout-section-head admin-cashout-list-head"><div><h2>Yêu cầu điểm chuyên cần</h2><p>{Number(pageInfo.total || 0).toLocaleString('vi-VN')} yêu cầu trong database</p></div><div className="admin-cashout-filters">
      <input type="search" aria-label="Tìm yêu cầu" placeholder="Tìm mã, sinh viên, môn học…" value={search} onChange={(event) => setSearch(event.target.value)} />
      <GlideSelect options={[{ value: '', label: 'Tất cả trạng thái', tag: 'Tất cả' }, { value: 'PENDING_REVIEW', label: 'Chờ duyệt', tag: 'Mới' }, { value: 'APPROVED', label: 'Đã duyệt', tag: 'Chờ ghi' }, { value: 'COMPLETED', label: 'Đã ghi nhận', tag: 'Xong' }, { value: 'REJECTED', label: 'Từ chối', tag: 'Hoàn điểm' }, { value: 'FAILED', label: 'Ghi nhận lỗi', tag: 'Lỗi' }]} value={status} onChange={setStatus} surfaceColor="#ffffff" highlightColor="rgba(22, 121, 75, 0.08)" textColor="#26352c" accentColor="#16794b" size="md" radius={9} menuWidth={200} placeholder="Lọc trạng thái" ariaLabel="Lọc trạng thái" />
      <button type="button" className="button button-light" onClick={() => void exportCsv()} disabled={exportBusy}>{exportBusy ? 'Đang xuất…' : 'Xuất CSV'}</button>
    </div></div>

    <section className="admin-cashout-table-wrap" aria-label="Danh sách yêu cầu đổi điểm chuyên cần">
      {requestsQuery.loading ? <div className="admin-cashout-muted">Đang tải yêu cầu…</div> : requestsQuery.error ? <div className="admin-cashout-error">{requestsQuery.error}</div> : requests.length === 0 ? <div className="admin-cashout-empty"><strong>Chưa có yêu cầu</strong><span>Yêu cầu mới sẽ xuất hiện tại đây.</span></div> : <div className="admin-cashout-scroll"><table className="admin-cashout-table">
        <thead><tr><th>Mã</th><th>Sinh viên</th><th>Môn học</th><th>Điểm đổi</th><th>Điểm chuyên cần</th><th>Trạng thái</th><th>Gửi lúc</th><th></th></tr></thead>
        <tbody>{requests.map((request) => { const id = String(request.training_redemption_id); return <tr key={id} className={String(selected?.trainingRedemptionId) === id ? 'selected' : ''}>
          <td>#{id}</td><td><strong>{request.student_name}</strong><small>{request.student_code}</small></td><td>{request.course_code}</td><td>{number(request.points)}</td><td className="amount">{training(request.training_points)}</td><td><span className={`admin-cashout-status ${String(request.status).toLowerCase()}`}>{statusNames[String(request.status)] || request.status}</span></td><td>{date(request.created_at)}</td><td><button type="button" className="admin-cashout-detail-button" onClick={() => void openDetail(id)} disabled={detailBusy}>{String(selected?.trainingRedemptionId) === id ? 'Đóng' : 'Chi tiết'}</button></td>
        </tr>; })}</tbody>
      </table></div>}
      <div className="admin-cashout-pagination"><span>Trang {page} / {Math.max(1, Number(pageInfo.totalPages || 1))}</span><div><button type="button" onClick={() => { setPage((value) => Math.max(1, value - 1)); setSelected(null); }} disabled={page <= 1 || requestsQuery.loading}>Trước</button><button type="button" onClick={() => { setPage((value) => value + 1); setSelected(null); }} disabled={page >= Number(pageInfo.totalPages || 1) || requestsQuery.loading}>Tiếp</button></div></div>
    </section>

    {selected && <section className="admin-cashout-detail" aria-labelledby="training-detail-title">
      <div className="admin-cashout-section-head"><div><h2 id="training-detail-title">Yêu cầu #{selected.trainingRedemptionId}</h2><p>{selected.fullName} · {selected.email}</p></div><span className={`admin-cashout-status ${String(selected.status).toLowerCase()}`}>{statusNames[String(selected.status)] || selected.status}</span></div>
      <div className="admin-cashout-recipient"><div><span>Họ tên sinh viên</span><strong>{selected.studentName}</strong></div><div><span>Mã sinh viên</span><strong>{selected.studentCode}</strong></div><div><span>Mã môn học</span><strong>{selected.courseCode}</strong></div><div><span>Điểm đổi / điểm chuyên cần</span><strong>{number(selected.points)} · {training(selected.trainingPoints)} điểm chuyên cần</strong></div></div>
      <p className="admin-cashout-snapshot">Tỷ lệ đã chốt: {number(selected.pointsPerStep)} điểm = {training(selected.trainingPointsPerStep)} điểm chuyên cần · Phiên bản {selected.policyVersion} · Gửi lúc {date(selected.createdAt)}</p>
      {selected.decisionReason && <p className="admin-cashout-detail-reason">Lý do: {selected.decisionReason}</p>}
      {selected.completionReference && <p className="admin-cashout-detail-reason">Mã xác nhận: {selected.completionReference}</p>}
      {selected.status === 'PENDING_REVIEW' && <div className="admin-cashout-actions"><form onSubmit={(event) => void mutate(event, 'approve')}><button type="submit" className="button button-dark">Duyệt yêu cầu</button></form><form onSubmit={(event) => void mutate(event, 'reject')}><label><span>Lý do từ chối</span><input name="reason" required minLength={4} maxLength={255} placeholder="Nêu lý do để sinh viên biết" /></label><button type="submit" className="button button-danger">Từ chối và hoàn điểm</button></form></div>}
      {selected.status === 'APPROVED' && <div className="admin-cashout-actions"><form onSubmit={(event) => void mutate(event, 'complete')}><label><span>Mã xác nhận ghi nhận</span><input name="completionReference" required minLength={3} maxLength={120} placeholder="Mã biên nhận hoặc đối soát" /></label><button type="submit" className="button button-dark">Xác nhận đã ghi nhận</button></form><form onSubmit={(event) => void mutate(event, 'failed')}><label><span>Lý do ghi nhận thất bại</span><input name="failureReason" required minLength={4} maxLength={255} placeholder="Nêu rõ lý do" /></label><label className="admin-cashout-confirm"><input name="notRecorded" type="checkbox" required /><span>Tôi xác nhận điểm chuyên cần chưa được ghi nhận</span></label><button type="submit" className="button button-danger">Đánh dấu lỗi và hoàn điểm</button></form></div>}
    </section>}
  </div>;
}
