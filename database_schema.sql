-- =============================================
-- Azapp 统一用户中心数据库表结构(MySQL)
-- 支持 Azapp 与 AzKpop 双站点一号通行
-- =============================================

-- 用户主表(全局唯一)
CREATE TABLE IF NOT EXISTS `users` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户ID,主键',
    `account` VARCHAR(50) NOT NULL COMMENT '账号(用户名/邮箱/手机号),全局唯一',
    `email` VARCHAR(100) DEFAULT NULL COMMENT '邮箱',
    `phone` VARCHAR(20) DEFAULT NULL COMMENT '手机号',
    `password_hash` VARCHAR(255) DEFAULT NULL COMMENT 'bcrypt 密码哈希;管理员/纯验证码账号为 NULL',
    `nickname` VARCHAR(50) NOT NULL COMMENT '昵称',
    `avatar_url` VARCHAR(500) DEFAULT NULL COMMENT '头像URL',
    `birthday` DATE DEFAULT NULL COMMENT '生日(YYYY-MM-DD)',
    `gender` ENUM('male','female','other') DEFAULT NULL COMMENT '性别',
    `role` VARCHAR(20) NOT NULL DEFAULT 'user' COMMENT '角色:user/admin(管理员唯一判定依据)',
    `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态:1-正常,0-禁用',
    `failed_login_count` INT NOT NULL DEFAULT 0 COMMENT '连续失败登录次数',
    `locked_until` DATETIME DEFAULT NULL COMMENT '锁定截止时间',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_account` (`account`),
    UNIQUE KEY `uk_email` (`email`),
    UNIQUE KEY `uk_phone` (`phone`),
    KEY `idx_status` (`status`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户主表';

-- 会话表(登录状态)
CREATE TABLE IF NOT EXISTS `sessions` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL COMMENT '用户ID',
    `session_token` VARCHAR(255) NOT NULL,
    `refresh_token` VARCHAR(255) NOT NULL,
    `device_info` VARCHAR(500) DEFAULT NULL,
    `ip_address` VARCHAR(50) DEFAULT NULL,
    `site` VARCHAR(50) NOT NULL COMMENT '登录站点',
    `expires_at` DATETIME NOT NULL,
    `refresh_expires_at` DATETIME DEFAULT NULL COMMENT 'refresh 绝对上限(不顺延)',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_session_token` (`session_token`),
    UNIQUE KEY `uk_refresh_token` (`refresh_token`),
    KEY `idx_user_id` (`user_id`),
    KEY `idx_expires_at` (`expires_at`),
    CONSTRAINT `fk_session_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='会话表';

-- 操作日志表
CREATE TABLE IF NOT EXISTS `user_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED DEFAULT NULL,
    `action` VARCHAR(50) NOT NULL,
    `site` VARCHAR(50) NOT NULL,
    `ip_address` VARCHAR(50) DEFAULT NULL,
    `user_agent` VARCHAR(500) DEFAULT NULL,
    `details` TEXT DEFAULT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    KEY `idx_user_id` (`user_id`),
    KEY `idx_action` (`action`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户操作日志表';

-- 邮箱验证码临时表(统一语义:哈希存储、尝试上限、成功即删)
CREATE TABLE IF NOT EXISTS `email_verifications` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `email` VARCHAR(100) NOT NULL,
    `code_hash` VARCHAR(64) NOT NULL COMMENT '验证码的 SHA-256',
    `attempts` INT NOT NULL DEFAULT 0,
    `expires_at` DATETIME NOT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_email` (`email`),
    KEY `idx_expires_at` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮箱验证码临时表';

-- 站点配置表
CREATE TABLE IF NOT EXISTS `site_config` (
    `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
    `site_key` VARCHAR(50) NOT NULL,
    `site_name` VARCHAR(100) NOT NULL,
    `domain` VARCHAR(200) NOT NULL,
    `enabled` TINYINT NOT NULL DEFAULT 1,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_site_key` (`site_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='站点配置表';

-- 初始化站点配置(可重复执行)
INSERT IGNORE INTO `site_config` (`site_key`, `site_name`, `domain`) VALUES
('azapp', 'Azapp主站', 'azapp.com'),
('azkpop', 'AzKpop附属站', 'azkpop.com');
