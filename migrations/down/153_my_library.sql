-- Before going back: cancel open dot orders, or the older code hands them to the personal assistant.
DROP TABLE library_portions;
DROP TABLE library_courses;
DROP TABLE library_positions;
DROP TABLE library_connects;
DROP TABLE library_devices;
ALTER TABLE assistant_orders DROP COLUMN executor;
