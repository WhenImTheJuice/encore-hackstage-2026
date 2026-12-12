import { redirect } from "next/navigation";

// No landing page: open straight into the fan feed.
export default function Index() {
  redirect("/vote");
}
