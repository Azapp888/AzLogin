-- =============================================
-- 为 users 表补充 birthday / gender 两列
--
-- 背景:models/User.js 的 INSERT 语句硬写了这两列,但 database_schema.sql 里没有,
-- 按文档初始化 MySQL 后注册会直接 500(审计 S1-24)。
--
-- 执行顺序:
--   1. 先执行 database_schema.sql(建表;新库已含这两列,本迁移会自动跳过)
--   2. 再执行本文件:mysql -u root -p azapp_auth < migrations/add_user_birthday_gender.sql
--
-- 幂等性说明:
--   MySQL 8.0 不支持 ADD COLUMN IF NOT EXISTS(那是 MariaDB 语法),
--   因此这里查 information_schema 后按需执行,重复跑不会报 1060 Duplicate column。
-- =============================================

SET @db_name = DATABASE();

-- birthday
SET @has_birthday = (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'users' AND COLUMN_NAME = 'birthday'
);
SET @sql_birthday = IF(@has_birthday = 0,
    'ALTER TABLE `users` ADD COLUMN `birthday` DATE DEFAULT NULL COMMENT ''生日（YYYY-MM-DD）'' AFTER `avatar_url`',
    'SELECT ''users.birthday 已存在，跳过'' AS msg'
);
PREPARE stmt_birthday FROM @sql_birthday;
EXECUTE stmt_birthday;
DEALLOCATE PREPARE stmt_birthday;

-- gender
SET @has_gender = (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'users' AND COLUMN_NAME = 'gender'
);
SET @sql_gender = IF(@has_gender = 0,
    'ALTER TABLE `users` ADD COLUMN `gender` ENUM(''male'',''female'',''other'') DEFAULT NULL COMMENT ''性别'' AFTER `birthday`',
    'SELECT ''users.gender 已存在，跳过'' AS msg'
);
PREPARE stmt_gender FROM @sql_gender;
EXECUTE stmt_gender;
DEALLOCATE PREPARE stmt_gender;
