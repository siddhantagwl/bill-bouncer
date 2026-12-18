import type { Metadata } from "next";
import { SignScreen } from "@/components/sign-screen";

export const metadata: Metadata = { title: "Sign-off queue · Bill Bouncer" };

export default function SignPage() {
  return <SignScreen />;
}
