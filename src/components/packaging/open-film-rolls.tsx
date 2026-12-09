import Big from "big.js";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getOpenFilmRollsFn } from "@/server-functions/manufacturing/packaging/get-open-film-rolls-fn";

const plain = (value: string) => new Big(value).toString();
const when = (value: Date | string) => new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "Asia/Karachi" }).format(new Date(value));

// Read-only: rolls on the machine that the next packing of that film will continue.
export function OpenFilmRolls() {
  const query = useQuery({ queryKey: ["film-rolls", "open"], queryFn: () => getOpenFilmRollsFn() });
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
                  <TableCell className="tabular-nums">{`${plain(roll.remainingKg)} of ${plain(roll.weightKg)} kg left`}</TableCell>
                  <TableCell>{roll.batchId}</TableCell>
                  <TableCell>{when(roll.openedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
