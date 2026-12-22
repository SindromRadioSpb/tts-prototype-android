-- Fence retries and transfers even when the same assistant credential retakes a task.
-- NULL is permitted for existing tasks until their first new claim.
ALTER TABLE mentor_tasks ADD COLUMN private_lease_generation TEXT;
