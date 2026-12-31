-- 测试数据标记（生成测试数据模块）
-- seed_batch_id 非空表示该行由「生成测试数据」创建，前端据此展示「测试」标记。
-- 与 seed_batches.id 对应；批次被清除时随实体一并删除。

ALTER TABLE users ADD COLUMN seed_batch_id INTEGER;
ALTER TABLE workspaces ADD COLUMN seed_batch_id INTEGER;
ALTER TABLE number_templates ADD COLUMN seed_batch_id INTEGER;
ALTER TABLE applications ADD COLUMN seed_batch_id INTEGER;

CREATE INDEX IF NOT EXISTS idx_users_seed_batch ON users(seed_batch_id);
CREATE INDEX IF NOT EXISTS idx_workspaces_seed_batch ON workspaces(seed_batch_id);
CREATE INDEX IF NOT EXISTS idx_templates_seed_batch ON number_templates(seed_batch_id);
CREATE INDEX IF NOT EXISTS idx_applications_seed_batch ON applications(seed_batch_id);
