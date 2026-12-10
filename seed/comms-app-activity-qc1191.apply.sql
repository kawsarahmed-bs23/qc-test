-- QC-1191: the Communications right panel shows the driver's last app activity.
-- Adds one inbound In-App message, dated now, to the thread of the newest linked driver
-- (auth.Users.UserUUID set) who has ever been messaged, copied from that driver's newest message.
-- An inbound In-App message is app activity (QC-1190), so the panel reads "Last app activity <now>".
-- The body is a fixed marker; remove.sql deletes by it. Re-running replaces the row.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Marker nvarchar(100) = N'E2E-QC1191-APP-ACTIVITY';
DECLARE @CreatedUtc datetime = DATEADD(MINUTE, -1, GETUTCDATE());

BEGIN TRANSACTION;

DELETE app.Messages WHERE MessageBody = @Marker;

DECLARE @DriverId nvarchar(450) =
(
    SELECT TOP 1 m.DriverUserID_FK
    FROM app.Messages m
    JOIN auth.Users u ON u.Id = m.DriverUserID_FK
    WHERE m.Active = 1 AND u.UserUUID IS NOT NULL
    ORDER BY m.Created DESC
);

IF @DriverId IS NULL
    THROW 50002, 'No linked driver has ever been messaged; nothing to seed.', 1;

DECLARE @TemplateId int =
(
    SELECT TOP 1 m.MessageID
    FROM app.Messages m
    WHERE m.Active = 1 AND m.DriverUserID_FK = @DriverId
    ORDER BY m.Created DESC
);

INSERT app.Messages
(
    Created, Updated, Active, OrderAssignmentID_FK, DriverUserID_FK, VendorID_FK,
    MessageBody, PhoneNumber, SentAt, IsActioned, Direction, MessageType, Channel
)
SELECT
    @CreatedUtc, @CreatedUtc, 1, t.OrderAssignmentID_FK, t.DriverUserID_FK, t.VendorID_FK,
    @Marker, t.PhoneNumber, @CreatedUtc, 1, 10, t.MessageType, 20
FROM app.Messages t
WHERE t.MessageID = @TemplateId;

COMMIT TRANSACTION;

SELECT CONCAT('SEED message=', SCOPE_IDENTITY(), ';driver=', @DriverId) AS Seeded;
