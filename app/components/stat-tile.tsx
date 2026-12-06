import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader } from "~/components/ui/card";

/** A dashboard tile: a label, one headline value, and an optional note or extra content. */
export function StatTile({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: string;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
        {children}
      </CardContent>
    </Card>
  );
}
