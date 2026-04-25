import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Loader2, RefreshCw, CalendarDays, AlertTriangle } from "lucide-react";
import type { Library } from "@shared/schema";

function formatDate(d: string | Date | null | undefined) {
  if (!d) return "—";
  const date = new Date(d);
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleDateString();
}

function getStatus(lib: Library): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } {
  if (!lib.isActive) return { label: "Inactive", variant: "destructive" };
  if (!lib.subscriptionEndDate) return { label: "No subscription", variant: "outline" };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(lib.subscriptionEndDate);
  if (end < today) return { label: "Expired", variant: "destructive" };
  const diffDays = Math.ceil((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays <= 7) return { label: `Expiring in ${diffDays}d`, variant: "secondary" };
  return { label: "Active", variant: "default" };
}

export default function ManageLibrarySubscriptions() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Library | null>(null);
  const [renewing, setRenewing] = useState<Library | null>(null);
  const [renewMonths, setRenewMonths] = useState("1");
  const [form, setForm] = useState({
    subscriptionStartDate: "",
    subscriptionEndDate: "",
    isActive: true,
    subscriptionWarningDays: 7,
  });

  const { data: libraries, isLoading } = useQuery<Library[]>({
    queryKey: ["/api/libraries"],
  });

  const updateMutation = useMutation({
    mutationFn: async (vars: { id: number; body: any }) => {
      return await apiRequest("PATCH", `/api/libraries/${vars.id}/subscription`, vars.body);
    },
    onSuccess: () => {
      toast({ title: "Subscription updated" });
      queryClient.invalidateQueries({ queryKey: ["/api/libraries"] });
      setEditing(null);
    },
    onError: (e: Error) => {
      toast({ title: "Update failed", description: e.message, variant: "destructive" });
    },
  });

  const renewMutation = useMutation({
    mutationFn: async (vars: { id: number; months: number }) => {
      return await apiRequest("POST", `/api/libraries/${vars.id}/subscription/renew`, { months: vars.months });
    },
    onSuccess: () => {
      toast({ title: "Subscription renewed" });
      queryClient.invalidateQueries({ queryKey: ["/api/libraries"] });
      setRenewing(null);
      setRenewMonths("1");
    },
    onError: (e: Error) => {
      toast({ title: "Renew failed", description: e.message, variant: "destructive" });
    },
  });

  const openEdit = (lib: Library) => {
    setEditing(lib);
    setForm({
      subscriptionStartDate: lib.subscriptionStartDate || "",
      subscriptionEndDate: lib.subscriptionEndDate || "",
      isActive: lib.isActive,
      subscriptionWarningDays: lib.subscriptionWarningDays ?? 7,
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Library Subscriptions</h1>
        <p className="text-muted-foreground">
          Manage per-library application subscription dates. When a library's subscription ends,
          its users will not be able to log in until it is renewed.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All Libraries</CardTitle>
          <CardDescription>Set the start and end dates for each library's app access</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <Table data-testid="table-library-subscriptions">
              <TableHeader>
                <TableRow>
                  <TableHead>Library</TableHead>
                  <TableHead>Start Date</TableHead>
                  <TableHead>End Date</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(libraries ?? []).map((lib) => {
                  const status = getStatus(lib);
                  return (
                    <TableRow key={lib.id} data-testid={`row-library-${lib.id}`}>
                      <TableCell>
                        <div className="font-medium">{lib.name}</div>
                        <div className="text-xs text-muted-foreground">{lib.email || ""}</div>
                      </TableCell>
                      <TableCell>{formatDate(lib.subscriptionStartDate)}</TableCell>
                      <TableCell>{formatDate(lib.subscriptionEndDate)}</TableCell>
                      <TableCell>
                        <Badge variant={status.variant}>{status.label}</Badge>
                      </TableCell>
                      <TableCell className="text-right space-x-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openEdit(lib)}
                          data-testid={`button-edit-${lib.id}`}
                        >
                          <CalendarDays className="h-4 w-4 mr-1" /> Edit
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => setRenewing(lib)}
                          data-testid={`button-renew-${lib.id}`}
                        >
                          <RefreshCw className="h-4 w-4 mr-1" /> Renew
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {libraries?.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground py-10">
                      No libraries yet. Onboard a library first.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Edit dialog */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Subscription — {editing?.name}</DialogTitle>
            <DialogDescription>
              Set the start and end dates of this library's app access. Users from
              this library will be blocked from logging in after the end date.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Subscription Start Date</Label>
              <Input
                type="date"
                value={form.subscriptionStartDate}
                onChange={(e) => setForm({ ...form, subscriptionStartDate: e.target.value })}
                data-testid="input-start-date"
              />
            </div>
            <div className="space-y-2">
              <Label>Subscription End Date</Label>
              <Input
                type="date"
                value={form.subscriptionEndDate}
                onChange={(e) => setForm({ ...form, subscriptionEndDate: e.target.value })}
                data-testid="input-end-date"
              />
            </div>
            <div className="space-y-2">
              <Label>Show warning before expiry (days)</Label>
              <Input
                type="number"
                min="1"
                value={form.subscriptionWarningDays}
                onChange={(e) =>
                  setForm({
                    ...form,
                    subscriptionWarningDays: Math.max(1, parseInt(e.target.value) || 1),
                  })
                }
                data-testid="input-warning-days"
              />
              <p className="text-xs text-muted-foreground">
                Library users will see an in-app warning starting this many days before the subscription expires.
              </p>
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <Label className="font-medium">Library Active</Label>
                <p className="text-xs text-muted-foreground">If off, all users from this library are blocked from logging in.</p>
              </div>
              <Switch
                checked={form.isActive}
                onCheckedChange={(v) => setForm({ ...form, isActive: v })}
                data-testid="switch-active"
              />
            </div>
            {!form.isActive && (
              <div className="flex items-start gap-2 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4 mt-0.5" />
                Marking this library inactive will immediately prevent its users from signing in.
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              onClick={() =>
                editing && updateMutation.mutate({ id: editing.id, body: form })
              }
              disabled={updateMutation.isPending}
              data-testid="button-save-subscription"
            >
              {updateMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Renew dialog */}
      <Dialog open={!!renewing} onOpenChange={(o) => !o && setRenewing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Renew Subscription — {renewing?.name}</DialogTitle>
            <DialogDescription>
              Extend the library's subscription end date by the chosen number of months.
              The library will also be reactivated.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Months to add</Label>
              <Input
                type="number"
                min="1"
                value={renewMonths}
                onChange={(e) => setRenewMonths(e.target.value)}
                data-testid="input-renew-months"
              />
            </div>
            <div className="text-sm text-muted-foreground">
              Current end date: <span className="font-medium">{formatDate(renewing?.subscriptionEndDate)}</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenewing(null)}>Cancel</Button>
            <Button
              onClick={() =>
                renewing && renewMutation.mutate({ id: renewing.id, months: parseInt(renewMonths) || 1 })
              }
              disabled={renewMutation.isPending}
              data-testid="button-confirm-renew"
            >
              {renewMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Renew
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
