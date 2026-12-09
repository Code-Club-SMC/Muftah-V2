import Big from "big.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOpenFilmRolls } from "@/hooks/manufacturing/packaging/use-batch-packing";

const kg = (value: string) => new Big(value).toString();
const day = (value: Date | string) => new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "Asia/Karachi" }).format(new Date(value));

// Read-only: rolls on the machine that the next packing of that film will continue.
export function OpenFilmRolls() {
  const query = useOpenFilmRolls();
  if (query.isError || !query.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Film rolls on the machine</CardTitle>
        <CardDescription>The next packing of each film continues its roll.</CardDescription>
      </CardHeader>
      <CardContent>
        {query.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No film roll is open.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Film</TableHead>
                <TableHead>Floor</TableHead>
                <TableHead>Left</TableHead>
                <TableHead>Put on in batch</TableHead>
                <TableHead>On since</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((roll) => (
                <TableRow key={roll.id}>
                  <TableCell>{roll.film}</TableCell>
                  <TableCell>{roll.floor}</TableCell>
                  <TableCell className="tabular-nums">{`${kg(roll.remainingKg)} of ${kg(roll.weightKg)} kg left`}</TableCell>
                  <TableCell>{roll.batchId}</TableCell>
                  <TableCell>{day(roll.openedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
