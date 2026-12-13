import { TrainingPointsService } from './training-points.service';

describe('training-point refunds', () => {
  const request = { wallet_id: 2, points: 500 };

  it('does not mint points without a matching debit', async () => {
    const manager = { query: jest.fn().mockResolvedValue([]) };
    const service = new TrainingPointsService({} as never);
    const refunded = await (service as any).refund(manager, request, '1', 'Từ chối', 'admin-1', undefined, 'REJECTED', 'REJECT_TRAINING_POINT');
    expect(refunded).toBe(0);
    expect(manager.query.mock.calls.some(([sql]: [string]) => sql.includes("'TRAINING_REFUND'"))).toBe(false);
  });

  it('refunds the original points when the debit exists', async () => {
    const manager = { query: jest.fn().mockResolvedValueOnce([{ transaction_id: 12 }]).mockResolvedValue([]) };
    const service = new TrainingPointsService({} as never);
    const refunded = await (service as any).refund(manager, request, '2', 'Không ghi nhận được', 'admin-1', undefined, 'FAILED', 'FAIL_TRAINING_POINT');
    expect(refunded).toBe(500);
    expect(manager.query.mock.calls.some(([sql]: [string]) => sql.includes("'TRAINING_REFUND'"))).toBe(true);
  });
});

describe('training-point CSV export', () => {
  it('exports the filtered rows and records an audit entry', async () => {
    const rows = [{ training_redemption_id: 7, student_name: 'Nguyễn Văn An', training_points: '0.5000' }];
    const db = { query: jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([]) };
    const service = new TrainingPointsService(db as never);

    const result = await service.adminExport('PH12345', 'APPROVED', 'admin-1', '127.0.0.1');

    expect(result.items).toEqual(rows);
    expect(result.limited).toBe(false);
    expect(result.exportedAt).toBeTruthy();
    expect(db.query.mock.calls[0][0]).toContain('LIMIT 50000');
    expect(db.query.mock.calls[0][1]).toEqual([
      'PH12345', '%PH12345%', '%PH12345%', '%PH12345%', '%PH12345%', '%PH12345%', '%PH12345%', 'APPROVED', 'APPROVED',
    ]);
    expect(db.query.mock.calls[1][1][1]).toBe('EXPORT_TRAINING_POINTS_CSV');
  });
});
