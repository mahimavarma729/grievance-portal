import PortalShell from "@/app/_components/PortalShell";

export default function CitizenPortalPage() {
  return (
    <PortalShell
      title="Citizen Portal"
      description="Submit grievances, track status by reference number, and confirm or dispute resolutions here (coming in later tasks)."
      allowedRoles={["citizen"]}
    />
  );
}
