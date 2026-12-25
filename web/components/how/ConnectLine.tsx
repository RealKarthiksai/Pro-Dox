"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, getToken, Me } from "@/lib/api";

/** One line to the connect page: the first project's when signed in, otherwise the home page. */
export function ConnectLine() {
  const [href, setHref] = useState("/home");
  useEffect(() => {
    if (!getToken()) return;
    api<Me>("/api/me")
      .then((me) => { if (me.projects[0]) setHref(`/p/${me.projects[0].id}/connect`); })
      .catch(() => undefined); // signed out or offline: the link stays on /home
  }, []);
  return (
    <p>
      Ready to try it with your own agent? <Link href={href} className="link font-semibold">Connect your agent</Link>.
    </p>
  );
}
