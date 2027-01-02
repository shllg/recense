import type { ReviewView } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { KeyRound, MessagesSquare } from "lucide-react";
import { use, useState } from "react";
import { useIssueGrant } from "../api/mutations.ts";
import { grantsQuery } from "../api/queries.ts";
import type { MenuItem } from "../components/ui/Menu.tsx";
import type { MenuOrigin } from "../components/ui/menu-origin.ts";
import { useToast } from "../components/ui/Toast.tsx";
import { copyPromisedText } from "./clipboard.ts";
import { itemLink, PublicOrigin } from "./review-link.ts";
import { secondOpinionCommand } from "./second-opinion-command.ts";
import { useWakeTimer } from "./wake-timer.ts";

export type SecondOpinionMenu = {
  issue: MenuItem;
  revoke?: MenuItem;
  onOpenChange: (open: boolean) => void;
};

export function useRevokeGrantsItem(
  reviewId: string,
  onRevoke: (origin?: MenuOrigin) => void,
  { load, pending }: { load: boolean; pending: boolean },
): MenuItem | undefined {
  const list = useQuery({ ...grantsQuery(reviewId), enabled: load, subscribed: load });
  const grants = list.data?.grants;
  useWakeTimer(load && grants ? grants.map((grant) => grant.expiresAt) : [], () => void list.refetch());
  if (!grants?.length) return;
  return {
    label: "Revoke second-opinion codes",
    icon: KeyRound,
    disabled: pending,
    danger: true,
    opensDialog: true,
    onSelect: onRevoke,
  };
}

export function useSecondOpinionMenu(
  review: ReviewView,
  onRevoke: (origin?: MenuOrigin) => void,
): SecondOpinionMenu | undefined {
  const [open, setOpen] = useState(false);
  const issue = useIssueGrant(review.id, ["comment", "pick"]);
  const revoke = useRevokeGrantsItem(review.id, onRevoke, { load: open && !review.movedTo, pending: issue.isPending });
  const getOrigin = use(PublicOrigin);
  const router = useRouter();
  const toast = useToast();
  if (review.movedTo) return;

  const copy = async () => {
    if (!getOrigin || issue.isPending) return;
    try {
      const link = itemLink(router, review.id, getOrigin());
      const command = issue
        .mutateAsync()
        .then(({ code }) => secondOpinionCommand(link, code))
        .finally(issue.reset);
      if (await copyPromisedText(command)) {
        toast.show({
          tone: "success",
          title: "Prompt copied",
          description: "Paste it into another agent. The code works for 24 hours.",
        });
        return;
      }
    } catch {
      // Neither a grant response nor a clipboard error belongs in the toast.
    }
    toast.show({ tone: "danger", title: "Could not issue or copy the second-opinion code. Try again." });
  };
  return {
    issue: {
      label: "Get a second opinion",
      icon: MessagesSquare,
      disabled: !getOrigin || issue.isPending,
      onSelect: () => void copy(),
    },
    revoke,
    onOpenChange: setOpen,
  };
}
