SELECT 'CREATE DATABASE hunt_test OWNER hunt'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'hunt_test')\gexec
