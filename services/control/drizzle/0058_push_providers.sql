-- Push tokens: raw APNs and FCM tokens from the Capacitor app next to Expo tokens.
ALTER TABLE "push_tokens" DROP CONSTRAINT "push_tokens_provider_ck";--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_provider_ck" CHECK ("provider" IN ('expo', 'apns', 'fcm'));
