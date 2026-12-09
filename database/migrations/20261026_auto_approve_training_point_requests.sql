-- Apply once after 20261026_add_training_point_redemption.sql on databases that
-- already installed the feature. Existing request statuses are left unchanged.
ALTER TABLE training_point_requests
    MODIFY status ENUM('PENDING_REVIEW','APPROVED','COMPLETED','REJECTED','FAILED')
    NOT NULL DEFAULT 'APPROVED';
