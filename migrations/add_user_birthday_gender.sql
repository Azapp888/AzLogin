-- 添加用户生日和性别字段
ALTER TABLE `users`
ADD COLUMN `birthday` DATE DEFAULT NULL COMMENT '生日（YYYY-MM-DD）' AFTER `avatar_url`,
ADD COLUMN `gender` VARCHAR(10) DEFAULT NULL COMMENT '性别：male/female/secret' AFTER `birthday`;
