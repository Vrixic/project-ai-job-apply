import { InboxPanel } from "../../inbox-panel";

export const metadata = { title: "Inbox" };

export const dynamic = "force-dynamic";

export default function InboxPage() {
  return <InboxPanel authenticated />;
}
