import { PhoneCapture } from "@/components/learn/capture/phone-capture";

export default async function CapturePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PhoneCapture token={token} />;
}
