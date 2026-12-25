import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useSalesSettings, useUpdateSalesSettings } from "@/hooks/sales/use-sales-settings";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { hasPermission } from "@/lib/rbac";
import { COMPANY_NTN_MAX_LENGTH, companyNtnSchema } from "@/lib/sales/company-ntn";

export function CompanyDetailsSettings() {
  const { data: viewer } = useViewerAccess();
  const canManage = !!viewer && hasPermission(viewer.permissions, "sales.config.manage");
  const { data: settings, isLoading, error, refetch } = useSalesSettings();
  const save = useUpdateSalesSettings();
  // Null until the user types, so the saved number shows.
  const [draft, setDraft] = useState<string | null>(null);

  const saved = settings?.companyNtn ?? "";
  const value = draft ?? saved;
  const parsed = companyNtnSchema.safeParse(value);
  const problem = parsed.success ? save.error?.message : parsed.error.issues[0]?.message;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Company details</CardTitle>
        <CardDescription>
          The NTN is printed under the company phone number on every invoice. Leave it empty to
          print invoices without it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-16 w-full max-w-md" />
        ) : !settings ? (
          <Alert variant="destructive">
            <AlertTitle>Could not load company details</AlertTitle>
            <AlertDescription>{error?.message ?? "Please try again."}</AlertDescription>
            <AlertAction>
              <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                Retry
              </Button>
            </AlertAction>
          </Alert>
        ) : (
          <form
            className="max-w-md space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canManage || !parsed.success || save.isPending) return;
              save.mutate(
                { companyNtn: parsed.data },
                {
                  onSuccess: () => {
                    setDraft(null);
                    toast.success(parsed.data ? "Company NTN saved" : "Company NTN removed");
                  },
                },
              );
            }}
          >
            <Label htmlFor="company-ntn">Company NTN</Label>
            <div className="flex gap-2">
              <Input
                id="company-ntn"
                value={value}
                maxLength={COMPANY_NTN_MAX_LENGTH}
                placeholder="e.g. 1234567-8"
                disabled={!canManage || save.isPending}
                aria-invalid={!!problem}
                aria-describedby={problem ? "company-ntn-error" : undefined}
                onChange={(event) => {
                  save.reset();
                  setDraft(event.target.value);
                }}
              />
              {canManage && (
                <Button
                  type="submit"
                  disabled={!parsed.success || parsed.data === saved || save.isPending}
                >
                  {save.isPending ? "Saving..." : "Save"}
                </Button>
              )}
            </div>
            {problem && (
              <p id="company-ntn-error" role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            )}
            {viewer && !canManage && (
              <p className="text-sm text-muted-foreground">
                You need permission to manage sales configurations to change this.
              </p>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  );
}
