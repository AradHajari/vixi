-- Push tokens: browser web push subscriptions (JSON PushSubscription) next to Expo, APNs and FCM.
ALTER TABLE "push_tokens" DROP CONSTRAINT "push_tokens_provider_ck";--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_provider_ck" CHECK ("provider" IN ('expo', 'apns', 'fcm', 'webpush'));
