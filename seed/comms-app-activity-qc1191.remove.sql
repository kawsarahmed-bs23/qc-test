-- QC-1191: removes the In-App message comms-app-activity-qc1191.apply.sql added.
SET NOCOUNT ON;

DELETE app.Messages WHERE MessageBody = N'E2E-QC1191-APP-ACTIVITY';
