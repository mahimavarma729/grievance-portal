import PortalShell from "@/app/_components/PortalShell";

export default function DepartmentPortalPage() {
  return (
    <PortalShell
      title="Department Desk"
      description="View grievances assigned to your department, start work, and mark items completed with remarks (coming in later tasks)."
      allowedRoles={["department_staff"]}
    />
  );
}
