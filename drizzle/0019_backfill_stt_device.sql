-- Every row written before 0018 carries the old column default, 'openrouter', which now
-- means "always transcribe in the cloud" rather than "the cloud is the fallback". Left
-- alone, every browser that can recognise speech itself would be sent to a paid model.
UPDATE "app_settings" SET "sttProvider" = 'device';
