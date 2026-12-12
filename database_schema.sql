-- =============================================
-- Azapp 统一用户中心数据库表结构
-- 版本: 1.0.0
-- 说明: 支持Azapp和AzKpop双站点的一号通行
-- =============================================

-- 用户主表（全局唯一）
CREATE TABLE IF NOT EXISTS `users` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户ID，主键',
    `account` VARCHAR(50) NOT NULL COMMENT '账号（用户名/邮箱/手机号），全局唯一',
    `email` VARCHAR(100) DEFAULT NULL COMMENT '邮箱，可用于找回密码',
    `phone` VARCHAR(20) DEFAULT NULL COMMENT '手机号，可用于找回密码',
    `password_hash` VARCHAR(255) NOT NULL COMMENT '加密后的密码',
    `nickname` VARCHAR(50) NOT NULL COMMENT '昵称',
    `avatar_url` VARCHAR(500) DEFAULT NULL COMMENT '头像URL',
    `birthday` DATE DEFAULT NULL COMMENT '生日（YYYY-MM-DD）',
    `gender` ENUM('male','female','other') DEFAULT NULL COMMENT '性别',
    `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1-正常，0-禁用',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '注册时间',
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_account` (`account`),
    UNIQUE KEY `uk_email` (`email`),
    UNIQUE KEY `uk_phone` (`phone`),
    KEY `idx_status` (`status`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户主表';

-- 会话表（管理登录状态）
CREATE TABLE IF NOT EXISTS `sessions` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '会话ID，主键',
    `user_id` BIGINT UNSIGNED NOT NULL COMMENT '用户ID，关联users表',
    `session_token` VARCHAR(255) NOT NULL COMMENT '会话令牌',
    `refresh_token` VARCHAR(255) NOT NULL COMMENT '刷新令牌',
    `device_info` VARCHAR(500) DEFAULT NULL COMMENT '设备信息',
    `ip_address` VARCHAR(50) DEFAULT NULL COMMENT '登录IP',
    `site` VARCHAR(50) NOT NULL COMMENT '登录站点：azapp/azkpop',
    `expires_at` DATETIME NOT NULL COMMENT '过期时间',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_session_token` (`session_token`),
    UNIQUE KEY `uk_refresh_token` (`refresh_token`),
    KEY `idx_user_id` (`user_id`),
    KEY `idx_expires_at` (`expires_at`),
    CONSTRAINT `fk_session_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='会话表';

-- 操作日志表
CREATE TABLE IF NOT EXISTS `user_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID，主键',
    `user_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '用户ID，关联users表',
    `action` VARCHAR(50) NOT NULL COMMENT '操作类型：register/login/logout/update_profile/update_password',
    `site` VARCHAR(50) NOT NULL COMMENT '操作站点：azapp/azkpop',
    `ip_address` VARCHAR(50) DEFAULT NULL COMMENT '操作IP',
    `user_agent` VARCHAR(500) DEFAULT NULL COMMENT '用户代理',
    `details` TEXT DEFAULT NULL COMMENT '操作详情',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
    PRIMARY KEY (`id`),
    KEY `idx_user_id` (`user_id`),
    KEY `idx_action` (`action`),
    KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户操作日志表';

-- 站点配置表
CREATE TABLE IF NOT EXISTS `site_config` (
    `id` INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '配置ID，主键',
    `site_key` VARCHAR(50) NOT NULL COMMENT '站点标识：azapp/azkpop',
    `site_name` VARCHAR(100) NOT NULL COMMENT '站点名称',
    `domain` VARCHAR(200) NOT NULL COMMENT '站点域名',
    `enabled` TINYINT NOT NULL DEFAULT 1 COMMENT '是否启用：1-启用，0-禁用',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_site_key` (`site_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='站点配置表';

-- 邮箱验证码临时表
CREATE TABLE IF NOT EXISTS `email_verifications` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    `email` VARCHAR(100) NOT NULL COMMENT '邮箱地址',
    `code` VARCHAR(6) NOT NULL COMMENT '6位验证码',
    `expires_at` DATETIME NOT NULL COMMENT '过期时间',
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_email` (`email`),
    KEY `idx_expires_at` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮箱验证码临时表';

-- 初始化站点配置数据
INSERT INTO `site_config` (`site_key`, `site_name`, `domain`) VALUES
('azapp', 'Azapp主站', 'azapp.com'),
('azkpop', 'AzKpop附属站', 'azkpop.com');
