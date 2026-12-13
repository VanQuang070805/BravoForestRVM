import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { compare } from 'bcrypt';
import { DataSource, EntityManager } from 'typeorm';
import { escapeLike, pageOptions, pagedQuery } from '../../common/pagination';
import { SubmitTrainingPointDto, UpdateTrainingPointPolicyDto } from './training-points.dto';

const statuses = ['PENDING_REVIEW', 'APPROVED', 'COMPLETED', 'REJECTED', 'FAILED'];
const DECIMAL_SCALE = 10_000;
const MAX_TRAINING_POINT_UNITS = 99_999_999_999_999; // Matches DECIMAL(14,4) max 9999999999.9999

type Policy = {
  enabled: number | boolean;
  points_per_step: number | string | null;
  training_points_per_step: number | string | null;
  min_points: number | string | null;
  max_points_per_request: number | string | null;
  max_points_per_day: number | string | null;
  version: number | string;
};

@Injectable()
export class TrainingPointsService {
  constructor(private readonly db: DataSource) {}

  private async policyRow(manager?: EntityManager, lockMode: false | 'update' | 'share' = false): Promise<Policy | undefined> {
    const suffix = lockMode === 'update' ? ' FOR UPDATE' : lockMode === 'share' ? ' LOCK IN SHARE MODE' : '';
    const [row] = await (manager ?? this.db).query(
      `SELECT * FROM training_point_policy WHERE policy_id=1${suffix}`,
    );
    return row;
  }

  private policyDto(row?: Policy) {
    if (!row) return { enabled: false, configured: false };
    const configured = [row.points_per_step, row.training_points_per_step, row.min_points, row.max_points_per_request, row.max_points_per_day]
      .every((value) => value !== null && Number(value) > 0);
    return {
      enabled: Number(row.enabled) === 1,
      configured,
      pointsPerStep: row.points_per_step === null ? null : Number(row.points_per_step),
      trainingPointsPerStep: row.training_points_per_step === null ? null : Number(row.training_points_per_step),
      minPoints: row.min_points === null ? null : Number(row.min_points),
      maxPointsPerRequest: row.max_points_per_request === null ? null : Number(row.max_points_per_request),
      maxPointsPerDay: row.max_points_per_day === null ? null : Number(row.max_points_per_day),
      version: Number(row.version),
    };
  }

  customerPolicy() { return this.policyRow().then((row) => this.policyDto(row)); }
  adminPolicy() { return this.policyRow().then((row) => this.policyDto(row)); }

  async updatePolicy(dto: UpdateTrainingPointPolicyDto, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const current = await this.policyRow(manager, 'update');
      if (!current) throw new NotFoundException('Training-point policy is not installed. Apply the database migration first.');
      const integerValue = (incoming: number | null | undefined, stored: number | string | null) =>
        incoming === undefined ? (stored === null ? null : Number(stored)) : incoming;
      const decimalValue = dto.trainingPointsPerStep === undefined
        ? (current.training_points_per_step === null ? null : Number(current.training_points_per_step))
        : dto.trainingPointsPerStep;
      const next = {
        enabled: dto.enabled,
        pointsPerStep: integerValue(dto.pointsPerStep, current.points_per_step),
        trainingPointsPerStep: decimalValue === null ? null : Number(decimalValue.toFixed(4)),
        minPoints: integerValue(dto.minPoints, current.min_points),
        maxPointsPerRequest: integerValue(dto.maxPointsPerRequest, current.max_points_per_request),
        maxPointsPerDay: integerValue(dto.maxPointsPerDay, current.max_points_per_day),
      };
      const integers = [next.pointsPerStep, next.minPoints, next.maxPointsPerRequest, next.maxPointsPerDay];
      const configured = integers.every((entry) => entry !== null && Number.isSafeInteger(entry) && Number(entry) > 0)
        && next.trainingPointsPerStep !== null && Number.isFinite(next.trainingPointsPerStep) && next.trainingPointsPerStep > 0;
      if (next.enabled && !configured) throw new BadRequestException('Hãy nhập đầy đủ tỷ lệ và hạn mức trước khi bật đổi điểm chuyên cần.');
      if (configured) {
        const step = Number(next.pointsPerStep);
        const minimum = Number(next.minPoints);
        const maximum = Number(next.maxPointsPerRequest);
        const daily = Number(next.maxPointsPerDay);
        if (minimum % step !== 0 || maximum % step !== 0 || daily % step !== 0) {
          throw new BadRequestException('Các hạn mức điểm phải là bội số của điểm mỗi bậc.');
        }
        if (maximum < minimum || daily < maximum) {
          throw new BadRequestException('Hạn mức ngày phải lớn hơn hoặc bằng hạn mức lần, và hạn mức lần phải lớn hơn hoặc bằng mức tối thiểu.');
        }
        const maxAmountUnits = (maximum / step) * Math.round(Number(next.trainingPointsPerStep) * DECIMAL_SCALE);
        if (!Number.isSafeInteger(maxAmountUnits) || maxAmountUnits > MAX_TRAINING_POINT_UNITS) {
          throw new BadRequestException('Số điểm chuyên cần quy đổi tối đa vượt giới hạn hệ thống hỗ trợ.');
        }
      }
      await manager.query(
        `UPDATE training_point_policy SET enabled=?,points_per_step=?,training_points_per_step=?,min_points=?,
          max_points_per_request=?,max_points_per_day=?,version=version+1,updated_by=?,updated_at=NOW() WHERE policy_id=1`,
        [next.enabled ? 1 : 0, next.pointsPerStep, next.trainingPointsPerStep, next.minPoints,
          next.maxPointsPerRequest, next.maxPointsPerDay, actorId],
      );
      await this.audit(manager, actorId, 'UPDATE_TRAINING_POINT_POLICY', 'TRAINING_POINT_POLICY', 1, next, ip);
      return { ok: true, ...next, version: Number(current.version) + 1 };
    });
  }

  customerList(userId: string, page = '1', pageSize = '10') {
    const paging = pageOptions(page, pageSize);
    return pagedQuery(
      this.db,
      `SELECT training_redemption_id,points,training_points,status,student_name,student_code,course_code,
              completion_reference,decision_reason,created_at,reviewed_at,completed_at
       FROM training_point_requests WHERE user_id=? ORDER BY created_at DESC,training_redemption_id DESC`,
      'SELECT COUNT(*) total FROM training_point_requests WHERE user_id=?',
      [userId], paging,
    );
  }

  async submit(userId: string, dto: SubmitTrainingPointDto) {
    const [user] = await this.db.query('SELECT password_hash FROM users WHERE user_id=?', [userId]);
    if (!user || !(await compare(dto.currentPassword, user.password_hash))) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
    }
    const studentName = dto.studentName.trim().replace(/\s+/g, ' ');
    const studentCode = dto.studentCode.trim().toUpperCase();
    const courseCode = dto.courseCode.trim().toUpperCase();
    if (studentName.length < 2 || !/^[A-Z0-9._-]{2,50}$/.test(studentCode) || !/^[A-Z0-9._/-]{2,50}$/.test(courseCode)) {
      throw new BadRequestException('Thông tin sinh viên hoặc mã môn học chưa hợp lệ.');
    }

    try {
      return await this.db.transaction(async (manager) => {
        const [existing] = await manager.query(
          `SELECT training_redemption_id,user_id,points,training_points,status FROM training_point_requests
           WHERE idempotency_key=? FOR UPDATE`, [dto.idempotencyKey],
        );
        if (existing) return this.idempotent(existing, userId);

        const policy = await this.policyRow(manager, 'share');
        if (!policy || Number(policy.enabled) !== 1) throw new ConflictException('Tính năng đổi điểm chuyên cần đang tạm dừng.');
        if (!this.policyDto(policy).configured) throw new ConflictException('Chính sách đổi điểm chuyên cần chưa được cấu hình đầy đủ.');
        if (dto.policyVersion !== Number(policy.version)) throw new ConflictException('Chính sách vừa thay đổi. Vui lòng tải lại trang và kiểm tra tỷ lệ mới.');
        const step = Number(policy.points_per_step);
        const minimum = Number(policy.min_points);
        const maximum = Number(policy.max_points_per_request);
        const dailyMaximum = Number(policy.max_points_per_day);
        if (dto.points < minimum || dto.points > maximum || dto.points % step !== 0) {
          throw new BadRequestException(`Số điểm phải từ ${minimum.toLocaleString('vi-VN')} đến ${maximum.toLocaleString('vi-VN')} và là bội số của ${step.toLocaleString('vi-VN')}.`);
        }

        const [wallet] = await manager.query('SELECT wallet_id,status FROM wallets WHERE user_id=? FOR UPDATE', [userId]);
        if (!wallet || wallet.status !== 'ACTIVE') throw new ConflictException('Ví điểm hiện không thể giao dịch.');
        const [{ balance }] = await manager.query('SELECT COALESCE(SUM(points),0) balance FROM wallet_transactions WHERE wallet_id=?', [wallet.wallet_id]);
        if (Number(balance) < dto.points) throw new BadRequestException('Số dư điểm không đủ.');
        const [{ usedToday }] = await manager.query(
          `SELECT COALESCE(SUM(points),0) usedToday FROM training_point_requests
           WHERE user_id=? AND status IN ('PENDING_REVIEW','APPROVED','COMPLETED')
             AND created_at>=CURDATE() AND created_at<CURDATE()+INTERVAL 1 DAY`, [userId],
        );
        if (Number(usedToday) + dto.points > dailyMaximum) throw new ConflictException('Bạn đã đạt hạn mức đổi điểm chuyên cần trong ngày.');

        const rateUnits = Math.round(Number(policy.training_points_per_step) * DECIMAL_SCALE);
        const amountUnits = (dto.points / step) * rateUnits;
        if (!Number.isSafeInteger(amountUnits) || amountUnits <= 0 || amountUnits > MAX_TRAINING_POINT_UNITS) {
          throw new BadRequestException('Số điểm chuyên cần vượt giới hạn hỗ trợ.');
        }
        const trainingPoints = (amountUnits / DECIMAL_SCALE).toFixed(4);
        const inserted = await manager.query(
          `INSERT INTO training_point_requests(wallet_id,user_id,points,training_points,points_per_step,
            training_points_per_step,policy_version,student_name,student_code,course_code,status,idempotency_key,reviewed_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,'APPROVED',?,NOW())`,
          [wallet.wallet_id, userId, dto.points, trainingPoints, step, Number(policy.training_points_per_step),
            Number(policy.version), studentName, studentCode, courseCode, dto.idempotencyKey],
        );
        const id = String(inserted.insertId);
        await manager.query(
          `INSERT INTO wallet_transactions(wallet_id,txn_type,points,training_redemption_id,note)
           VALUES(?,'TRAINING_REDEEM',?,?,?)`,
          [wallet.wallet_id, -dto.points, id, `Đổi điểm chuyên cần · yêu cầu #${id}`],
        );
        await this.audit(manager, userId, 'CREATE_TRAINING_POINT_REQUEST', 'TRAINING_POINT', id,
          { points: dto.points, trainingPoints, studentCode, courseCode });
        return { trainingRedemptionId: id, points: dto.points, trainingPoints, status: 'APPROVED', idempotent: false };
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === 'ER_DUP_ENTRY') {
        const [existing] = await this.db.query(
          `SELECT training_redemption_id,user_id,points,training_points,status FROM training_point_requests WHERE idempotency_key=?`,
          [dto.idempotencyKey],
        );
        if (existing) return this.idempotent(existing, userId);
      }
      throw error;
    }
  }

  private idempotent(existing: any, userId: string) {
    if (String(existing.user_id) !== userId) throw new ConflictException('Idempotency key already belongs to another account');
    return {
      trainingRedemptionId: String(existing.training_redemption_id), points: Number(existing.points),
      trainingPoints: String(existing.training_points), status: existing.status, idempotent: true,
    };
  }

  adminList(search = '', status = '', page = '1', pageSize = '20') {
    if (status && !statuses.includes(status)) throw new BadRequestException('Invalid training-point status');
    const paging = pageOptions(page, pageSize);
    const trimmed = search.trim().slice(0, 100);
    const term = `%${escapeLike(trimmed)}%`;
    const params = [trimmed, term, term, term, term, term, term, status, status];
    const where = `WHERE (?='' OR CAST(t.training_redemption_id AS CHAR) LIKE ? ESCAPE '\\\\' OR u.full_name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\'
      OR t.student_name LIKE ? ESCAPE '\\\\' OR t.student_code LIKE ? ESCAPE '\\\\' OR t.course_code LIKE ? ESCAPE '\\\\') AND (?='' OR t.status=?)`;
    return pagedQuery(
      this.db,
      `SELECT t.training_redemption_id,t.points,t.training_points,t.status,t.student_name,t.student_code,t.course_code,
              t.completion_reference,t.created_at,t.reviewed_at,t.completed_at,u.full_name,u.email
       FROM training_point_requests t JOIN users u ON u.user_id=t.user_id ${where}
       ORDER BY t.created_at DESC,t.training_redemption_id DESC`,
      `SELECT COUNT(*) total FROM training_point_requests t JOIN users u ON u.user_id=t.user_id ${where}`,
      params, paging,
    );
  }

  async adminExport(search = '', status = '', actorId: string, ip?: string) {
    if (status && !statuses.includes(status)) throw new BadRequestException('Invalid training-point status');
    const trimmed = search.trim().slice(0, 100);
    const term = `%${escapeLike(trimmed)}%`;
    const params = [trimmed, term, term, term, term, term, term, status, status];
    const rows = await this.db.query(
      `SELECT t.training_redemption_id,t.student_name,t.student_code,t.course_code,t.points,t.training_points,
              t.status,t.decision_reason,t.completion_reference,t.created_at,t.reviewed_at,t.completed_at,
              u.full_name AS account_name,u.email
       FROM training_point_requests t JOIN users u ON u.user_id=t.user_id
       WHERE (?='' OR CAST(t.training_redemption_id AS CHAR) LIKE ? ESCAPE '\\\\' OR u.full_name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\'
         OR t.student_name LIKE ? ESCAPE '\\\\' OR t.student_code LIKE ? ESCAPE '\\\\' OR t.course_code LIKE ? ESCAPE '\\\\') AND (?='' OR t.status=?)
       ORDER BY t.created_at DESC,t.training_redemption_id DESC LIMIT 50000`,
      params,
    );
    await this.db.query(
      `INSERT INTO audit_logs(user_id,action,entity_type,entity_id,detail,ip_address) VALUES(?,?,?,?,?,?)`,
      [actorId, 'EXPORT_TRAINING_POINTS_CSV', 'TRAINING_POINT', null,
        JSON.stringify({ search: search.trim().slice(0, 100), status, rowCount: rows.length }), ip ?? null],
    );
    return { items: rows, exportedAt: new Date().toISOString(), limited: rows.length === 50_000 };
  }

  async adminDetail(id: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const [request] = await manager.query(
        `SELECT t.*,u.full_name,u.email FROM training_point_requests t JOIN users u ON u.user_id=t.user_id
         WHERE t.training_redemption_id=?`, [id],
      );
      if (!request) throw new NotFoundException('Không tìm thấy yêu cầu đổi điểm chuyên cần.');
      await this.audit(manager, actorId, 'VIEW_TRAINING_POINT_REQUEST', 'TRAINING_POINT', id, undefined, ip);
      return {
        trainingRedemptionId: String(request.training_redemption_id), userId: String(request.user_id),
        fullName: request.full_name, email: request.email, points: Number(request.points),
        trainingPoints: String(request.training_points), pointsPerStep: Number(request.points_per_step),
        trainingPointsPerStep: String(request.training_points_per_step), policyVersion: Number(request.policy_version),
        studentName: request.student_name, studentCode: request.student_code, courseCode: request.course_code,
        status: request.status, decisionReason: request.decision_reason, completionReference: request.completion_reference,
        createdAt: request.created_at, reviewedAt: request.reviewed_at, completedAt: request.completed_at,
      };
    });
  }

  approve(id: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id);
      if (request.status !== 'PENDING_REVIEW') throw new ConflictException('Chỉ có thể duyệt yêu cầu đang chờ.');
      await manager.query(
        `UPDATE training_point_requests SET status='APPROVED',reviewed_by=?,reviewed_at=NOW() WHERE training_redemption_id=?`,
        [actorId, id],
      );
      await this.audit(manager, actorId, 'APPROVE_TRAINING_POINT', 'TRAINING_POINT', id,
        { points: Number(request.points), trainingPoints: String(request.training_points) }, ip);
      return { ok: true, status: 'APPROVED' };
    });
  }

  reject(id: string, reason: string, actorId: string, ip?: string) {
    return this.refundPending(id, reason, actorId, ip, 'REJECTED', 'REJECT_TRAINING_POINT');
  }

  complete(id: string, reference: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id);
      if (request.status !== 'APPROVED') throw new ConflictException('Chỉ có thể hoàn tất yêu cầu đã duyệt.');
      await manager.query(
        `UPDATE training_point_requests SET status='COMPLETED',completion_reference=?,completed_by=?,completed_at=NOW()
         WHERE training_redemption_id=?`, [reference.trim(), actorId, id],
      );
      await this.audit(manager, actorId, 'COMPLETE_TRAINING_POINT', 'TRAINING_POINT', id,
        { completionReference: reference.trim() }, ip);
      return { ok: true, status: 'COMPLETED' };
    });
  }

  fail(id: string, reason: string, actorId: string, ip?: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id);
      if (request.status !== 'APPROVED') throw new ConflictException('Chỉ có thể báo lỗi yêu cầu đã duyệt.');
      const pointsRefunded = await this.refund(manager, request, id, reason, actorId, ip, 'FAILED', 'FAIL_TRAINING_POINT');
      return { ok: true, status: 'FAILED', pointsRefunded };
    });
  }

  private refundPending(id: string, reason: string, actorId: string, ip: string | undefined, status: 'REJECTED' | 'FAILED', action: string) {
    return this.db.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id);
      if (request.status !== 'PENDING_REVIEW') throw new ConflictException('Chỉ có thể từ chối yêu cầu đang chờ.');
      const pointsRefunded = await this.refund(manager, request, id, reason, actorId, ip, status, action);
      return { ok: true, status, pointsRefunded };
    });
  }

  private async lockRequest(manager: EntityManager, id: string) {
    const [request] = await manager.query(
      `SELECT training_redemption_id,wallet_id,user_id,points,training_points,status FROM training_point_requests
       WHERE training_redemption_id=? FOR UPDATE`, [id],
    );
    if (!request) throw new NotFoundException('Không tìm thấy yêu cầu đổi điểm chuyên cần.');
    return request;
  }

  private async refund(manager: EntityManager, request: any, id: string, reason: string, actorId: string, ip: string | undefined,
    status: 'REJECTED' | 'FAILED', action: string) {
    const [debit] = await manager.query(
      `SELECT transaction_id FROM wallet_transactions WHERE training_redemption_id=?
       AND txn_type='TRAINING_REDEEM' AND points<0 LIMIT 1 FOR UPDATE`, [id],
    );
    const pointsRefunded = debit ? Number(request.points) : 0;
    await manager.query(
      `UPDATE training_point_requests SET status=?,decision_reason=?,reviewed_by=?,reviewed_at=COALESCE(reviewed_at,NOW())
       WHERE training_redemption_id=?`, [status, reason.trim().slice(0, 255), actorId, id],
    );
    if (pointsRefunded > 0) {
      await manager.query(
        `INSERT INTO wallet_transactions(wallet_id,txn_type,points,training_redemption_id,created_by,note)
         VALUES(?,'TRAINING_REFUND',?,?,?,?)`,
        [request.wallet_id, pointsRefunded, id, actorId, `Hoàn điểm yêu cầu chuyên cần #${id}: ${reason.trim().slice(0, 150)}`],
      );
    }
    await this.audit(manager, actorId, action, 'TRAINING_POINT', id,
      { reason: reason.trim().slice(0, 255), pointsRefunded }, ip);
    return pointsRefunded;
  }

  private audit(manager: EntityManager, userId: string, action: string, entityType: string, entityId: string | number,
    detail?: unknown, ip?: string) {
    return manager.query(
      `INSERT INTO audit_logs(user_id,action,entity_type,entity_id,detail,ip_address) VALUES(?,?,?,?,?,?)`,
      [userId, action, entityType, entityId, detail == null ? null : JSON.stringify(detail), ip ?? null],
    );
  }
}
