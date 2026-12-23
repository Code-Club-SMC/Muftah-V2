import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateCustomerFn } from "@/server-functions/sales/customers-fn";
import { salesPeopleKeys } from "@/hooks/sales/use-sales-people";

interface Details {
  name: string;
  mobileNumber: string;
  city: string;
  address: string;
}

const FIELDS: { key: keyof Details; label: string; placeholder?: string }[] = [
  { key: "name", label: "Name" },
  { key: "mobileNumber", label: "Mobile", placeholder: "03XX-XXXXXXX" },
  { key: "city", label: "City" },
  { key: "address", label: "Address" },
];

/** Change a distributor's name and contact details. */
export function EditDistributorDetailsDialog({
  customer,
}: {
  customer: { id: string; name: string; mobileNumber?: string | null; city?: string | null; address?: string | null };
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<Details>({ name: "", mobileNumber: "", city: "", address: "" });

  const save = useMutation({
    mutationFn: updateCustomerFn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["distributor-profile", customer.id] });
      qc.invalidateQueries({ queryKey: salesPeopleKeys.all });
      toast.success("Distributor details saved");
      setOpen(false);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save the details"),
  });

  const start = () => {
    setDetails({
      name: customer.name,
      mobileNumber: customer.mobileNumber ?? "",
      city: customer.city ?? "",
      address: customer.address ?? "",
    });
    setOpen(true);
  };

  const nameMissing = !details.name.trim();

  return (
    <>
      <Button size="sm" variant="outline" onClick={start}>
        <Pencil className="size-4 mr-1.5" />
        Edit details
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit distributor details</DialogTitle>
            <DialogDescription>
              A new name shows everywhere this distributor appears, including past invoices.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (nameMissing) return;
              save.mutate({ data: { id: customer.id, ...details } });
            }}
          >
            {FIELDS.map((field) => (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={`distributor-${field.key}`}>{field.label}</Label>
                <Input
                  id={`distributor-${field.key}`}
                  value={details[field.key]}
                  placeholder={field.placeholder}
                  onChange={(event) => setDetails((prev) => ({ ...prev, [field.key]: event.target.value }))}
                  aria-invalid={field.key === "name" && nameMissing}
                />
                {field.key === "name" && nameMissing && (
                  <p className="text-xs text-destructive">Enter a name.</p>
                )}
              </div>
            ))}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={nameMissing || save.isPending}>
                {save.isPending ? "Saving..." : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
