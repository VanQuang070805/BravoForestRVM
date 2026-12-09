-- Apply once to an existing BravoForest database. The feature starts disabled.
ALTER TABLE wallet_transactions
    DROP CONSTRAINT chk_wt_rules,
    MODIFY txn_type ENUM('EARN','REDEEM','REFUND','ADJUST','EXPIRE','CASHOUT','CASHOUT_REFUND','TRAINING_REDEEM','TRAINING_REFUND') NOT NULL,
    ADD COLUMN training_redemption_id BIGINT UNSIGNED NULL AFTER cashout_id,
    ADD CONSTRAINT chk_wt_rules CHECK (
           (txn_type = 'EARN'   AND points > 0  AND session_id IS NOT NULL AND redemption_id IS NULL AND cashout_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'REDEEM' AND points < 0  AND redemption_id IS NOT NULL AND session_id IS NULL AND cashout_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'REFUND' AND points > 0  AND redemption_id IS NOT NULL AND session_id IS NULL AND cashout_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'ADJUST' AND points <> 0 AND created_by IS NOT NULL AND session_id IS NULL AND redemption_id IS NULL AND cashout_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'EXPIRE' AND points < 0  AND session_id IS NULL AND redemption_id IS NULL AND cashout_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'CASHOUT' AND points < 0 AND cashout_id IS NOT NULL AND session_id IS NULL AND redemption_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'CASHOUT_REFUND' AND points > 0 AND cashout_id IS NOT NULL AND session_id IS NULL AND redemption_id IS NULL AND training_redemption_id IS NULL)
        OR (txn_type = 'TRAINING_REDEEM' AND points < 0 AND training_redemption_id IS NOT NULL AND session_id IS NULL AND redemption_id IS NULL AND cashout_id IS NULL)
        OR (txn_type = 'TRAINING_REFUND' AND points > 0 AND training_redemption_id IS NOT NULL AND session_id IS NULL AND redemption_id IS NULL AND cashout_id IS NULL)
    ),
    ADD UNIQUE KEY uq_wt_training_redemption (training_redemption_id, txn_type);

CREATE TABLE training_point_policy (
    policy_id                       TINYINT UNSIGNED PRIMARY KEY,
    enabled                         BOOLEAN NOT NULL DEFAULT FALSE,
    points_per_step                 INT UNSIGNED NULL,
    training_points_per_step        DECIMAL(12,4) UNSIGNED NULL,
    min_points                      INT UNSIGNED NULL,
    max_points_per_request          INT UNSIGNED NULL,
    max_points_per_day              INT UNSIGNED NULL,
    version                         INT UNSIGNED NOT NULL DEFAULT 1,
    updated_by                      BIGINT UNSIGNED NULL,
    updated_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_tpp_user FOREIGN KEY (updated_by) REFERENCES users(user_id),
    CONSTRAINT chk_tpp_values CHECK (
        policy_id = 1 AND (enabled = FALSE OR (
            points_per_step > 0 AND training_points_per_step > 0 AND min_points > 0
            AND max_points_per_request >= min_points
            AND max_points_per_day >= max_points_per_request
            AND MOD(min_points, points_per_step) = 0
            AND MOD(max_points_per_request, points_per_step) = 0
            AND MOD(max_points_per_day, points_per_step) = 0
        ))
    )
) ENGINE=InnoDB;

INSERT INTO training_point_policy(policy_id,enabled) VALUES(1,FALSE);

CREATE TABLE training_point_requests (
    training_redemption_id          BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    wallet_id                       BIGINT UNSIGNED NOT NULL,
    user_id                         BIGINT UNSIGNED NOT NULL,
    points                          INT UNSIGNED NOT NULL,
    training_points                 DECIMAL(14,4) UNSIGNED NOT NULL,
    points_per_step                 INT UNSIGNED NOT NULL,
    training_points_per_step        DECIMAL(12,4) UNSIGNED NOT NULL,
    policy_version                  INT UNSIGNED NOT NULL,
    student_name                    VARCHAR(120) NOT NULL,
    student_code                    VARCHAR(50) NOT NULL,
    course_code                     VARCHAR(50) NOT NULL,
    status                          ENUM('PENDING_REVIEW','APPROVED','COMPLETED','REJECTED','FAILED') NOT NULL DEFAULT 'APPROVED',
    decision_reason                 VARCHAR(255) NULL,
    completion_reference            VARCHAR(120) NULL,
    idempotency_key                 VARCHAR(64) NOT NULL UNIQUE,
    reviewed_by                     BIGINT UNSIGNED NULL,
    reviewed_at                     DATETIME NULL,
    completed_by                    BIGINT UNSIGNED NULL,
    completed_at                    DATETIME NULL,
    created_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_tpr_wallet FOREIGN KEY (wallet_id) REFERENCES wallets(wallet_id),
    CONSTRAINT fk_tpr_user FOREIGN KEY (user_id) REFERENCES users(user_id),
    CONSTRAINT fk_tpr_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(user_id),
    CONSTRAINT fk_tpr_completed_by FOREIGN KEY (completed_by) REFERENCES users(user_id),
    CONSTRAINT chk_tpr_values CHECK (
        points > 0 AND training_points > 0 AND points_per_step > 0
        AND training_points_per_step > 0 AND MOD(points, points_per_step) = 0
    ),
    INDEX idx_tpr_user_time (user_id, created_at),
    INDEX idx_tpr_status_time (status, created_at),
    INDEX idx_tpr_student_course (student_code, course_code)
) ENGINE=InnoDB;

ALTER TABLE wallet_transactions
    ADD CONSTRAINT fk_wt_training_redemption
    FOREIGN KEY (training_redemption_id) REFERENCES training_point_requests(training_redemption_id);
