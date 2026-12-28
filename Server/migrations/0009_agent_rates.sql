CREATE TABLE agent_rates (principal TEXT NOT NULL REFERENCES tokens(id),bucket TEXT NOT NULL,started_ms INTEGER NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(principal,bucket));
