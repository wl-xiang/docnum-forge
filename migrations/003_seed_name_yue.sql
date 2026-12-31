-- 测试数据命名统一为「粤」：把已生成的测试数据（seed_batch_id 非空）中的「湘」改写为「粤」。
-- 仅作用于「生成测试数据」模块创建的样例数据，不触碰任何真实业务数据。

UPDATE users SET display_name = replace(display_name, '湘', '粤')
WHERE seed_batch_id IS NOT NULL AND display_name LIKE '%湘%';

UPDATE workspaces SET name = replace(name, '湘', '粤'), description = replace(description, '湘', '粤')
WHERE seed_batch_id IS NOT NULL AND (name LIKE '%湘%' OR description LIKE '%湘%');

UPDATE number_templates SET name = replace(name, '湘', '粤')
WHERE seed_batch_id IS NOT NULL AND name LIKE '%湘%';

UPDATE applications SET title = replace(title, '湘', '粤')
WHERE seed_batch_id IS NOT NULL AND title LIKE '%湘%';
