import PortalShell from "@/app/_components/PortalShell";

export default function OfficerPortalPage() {
  return (
    <PortalShell
      title="Officer & Supervisor Portal"
      description="Review human-queue cases, confirm duplicate incident groups, monitor SLA alerts, and inspect the audit log (coming in later tasks)."
      allowedRoles={["officer", "supervisor"]}
    />
  );
}
