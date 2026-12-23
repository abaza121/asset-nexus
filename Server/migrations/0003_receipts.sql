CREATE TABLE receipts (
 principal TEXT NOT NULL, route TEXT NOT NULL, key TEXT NOT NULL,
 request_hash TEXT NOT NULL, status INTEGER, outcome TEXT,
 PRIMARY KEY(principal,route,key)
);
