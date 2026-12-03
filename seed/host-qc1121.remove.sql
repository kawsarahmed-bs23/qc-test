-- QC-1121: removes the 'E2E QC-1121 %' trucks and customers the truck-address cases (tests/app/truck-address.spec.ts) create in the host
-- database, with their TruckSettings or CustomerSettings row, every address row and link the truck form saved for them, and their location row.
-- Prints 'REMOVED left=<n>' with the number of 'E2E QC-1121 %' organisations still there (0 when clean).
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Orgs TABLE (Id int PRIMARY KEY);
INSERT @Orgs SELECT OrganisationID FROM auth.Organisations WHERE OrganisationName LIKE N'E2E QC-1121 %';

DECLARE @OrgAddresses TABLE (Id int PRIMARY KEY);
INSERT @OrgAddresses SELECT DISTINCT AddressID_FK FROM app.OrganisationAddresses WHERE OrganisationID_FK IN (SELECT Id FROM @Orgs);

BEGIN TRANSACTION;

DELETE app.OrganisationAddresses WHERE OrganisationID_FK IN (SELECT Id FROM @Orgs);
DELETE app.Addresses WHERE AddressID IN (SELECT Id FROM @OrgAddresses)
  AND NOT EXISTS (SELECT 1 FROM app.OrganisationAddresses oa WHERE oa.AddressID_FK = app.Addresses.AddressID)
  AND NOT EXISTS (SELECT 1 FROM app.JobAddresses ja WHERE ja.AddressID_FK = app.Addresses.AddressID);
DELETE auth.OrganisationLocations WHERE OrganisationIdFk IN (SELECT Id FROM @Orgs);
DELETE app.TruckSettings WHERE OrganisationID_FK IN (SELECT Id FROM @Orgs);
DELETE app.CustomerSettings WHERE OrganisationID_FK IN (SELECT Id FROM @Orgs);
DELETE auth.Organisations WHERE OrganisationID IN (SELECT Id FROM @Orgs);

COMMIT TRANSACTION;

SELECT CONCAT('REMOVED left=', (SELECT COUNT(*) FROM auth.Organisations WHERE OrganisationName LIKE N'E2E QC-1121 %'));
