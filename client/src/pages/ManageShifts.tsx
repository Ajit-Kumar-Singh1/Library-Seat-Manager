import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { Clock, Plus, Pencil, Trash2, Loader2, Lock } from "lucide-react";
import type { Shift } from "@shared/schema";

interface LibraryContextProps {
  libraryId: number | null;
}

interface ShiftForm {
  name: string;
  startTime: string;
  endTime: string;
  description: string;
}

const blankForm: ShiftForm = { name: "", startTime: "", endTime: "", description: "" };

function calcHours(start: string, end: string): number {
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return 0;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let s = sh * 60 + sm;
  let e = eh * 60 + em;
  if (e <= s) e += 24 * 60;
  return Math.round(((e - s) / 60) * 100) / 100;
}

export default function ManageShifts({ libraryId }: LibraryContextProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { canWrite } = useAuth();
  const hasWriteAccess = canWrite("/manage-shifts");

  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Shift | null>(null);
  const [deleting, setDeleting] = useState<Shift | null>(null);
  const [form, setForm] = useState<ShiftForm>(blankForm);

  const { data: shifts, isLoading } = useQuery<Shift[]>({
    queryKey: ["/api/shifts", libraryId],
    enabled: !!libraryId,
  });

  const createMutation = useMutation({
    mutationFn: async (data: ShiftForm) => {
      return apiRequest("POST", "/api/shifts", { ...data, libraryId });
    },
    onSuccess: () => {
      toast({ title: "Shift Created", description: "The shift has been added." });
      queryClient.invalidateQueries({ queryKey: ["/api/shifts"] });
      setCreateOpen(false);
      setForm(blankForm);
    },
    onError: (e: Error) => toast({ title: "Failed to create shift", description: e.message, variant: "destructive" }),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: ShiftForm }) => {
      return apiRequest("PATCH", `/api/shifts/${id}`, data);
    },
    onSuccess: () => {
      toast({ title: "Shift Updated", description: "Changes saved." });
      queryClient.invalidateQueries({ queryKey: ["/api/shifts"] });
      setEditing(null);
      setForm(blankForm);
    },
    onError: (e: Error) => toast({ title: "Failed to update shift", description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/shifts/${id}`),
    onSuccess: () => {
      toast({ title: "Shift Deleted", description: "The shift has been removed." });
      queryClient.invalidateQueries({ queryKey: ["/api/shifts"] });
      setDeleting(null);
    },
    onError: (e: Error) => toast({ title: "Failed to delete shift", description: e.message, variant: "destructive" }),
  });

  const openEdit = (s: Shift) => {
    setEditing(s);
    setForm({
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
      description: s.description || "",
    });
  };

  const handleSubmit = () => {
    if (!form.name.trim() || !form.startTime || !form.endTime) {
      toast({ title: "Validation", description: "Name, start time and end time are required.", variant: "destructive" });
      return;
    }
    if (calcHours(form.startTime, form.endTime) <= 0) {
      toast({ title: "Validation", description: "End time must be after start time.", variant: "destructive" });
      return;
    }
    if (editing) {
      updateMutation.mutate({ id: editing.id, data: form });
    } else {
      createMutation.mutate(form);
    }
  };

  if (!libraryId) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-center space-y-3">
          <div className="w-16 h-16 bg-muted rounded-full flex items-center justify-center mx-auto">
            <Clock className="w-8 h-8 text-muted-foreground" />
          </div>
          <h3 className="font-medium">Select a Library</h3>
          <p className="text-sm text-muted-foreground max-w-xs">
            Please select a library to manage shifts
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="manage-shifts-container">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Manage Shifts</h1>
          <p className="text-muted-foreground">
            Create custom shifts with your own names and timings for this library
          </p>
        </div>
        <Button
          onClick={() => { setForm(blankForm); setCreateOpen(true); }}
          disabled={!hasWriteAccess}
          data-testid="button-add-shift"
        >
          <Plus className="w-4 h-4 mr-2" />
          Add Shift
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Clock className="w-5 h-5" />
            Shifts ({shifts?.length || 0})
          </CardTitle>
          <CardDescription>
            Each shift has a custom name, start/end time, and computed duration. End time before start time means the shift wraps past midnight.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-3">
              {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : !shifts || shifts.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Clock className="w-12 h-12 mx-auto mb-3 opacity-50" />
              <p>No shifts defined yet</p>
              <p className="text-sm">Click "Add Shift" to create your first one</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Start</TableHead>
                  <TableHead>End</TableHead>
                  <TableHead>Hours</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shifts.map((s) => (
                  <TableRow key={s.id} data-testid={`shift-row-${s.id}`}>
                    <TableCell className="font-medium">{s.name}</TableCell>
                    <TableCell>{s.startTime}</TableCell>
                    <TableCell>{s.endTime}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{s.totalHours}h</Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm max-w-[260px] truncate">
                      {s.description || "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {hasWriteAccess ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEdit(s)}
                            data-testid={`button-edit-shift-${s.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive"
                            onClick={() => setDeleting(s)}
                            data-testid={`button-delete-shift-${s.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs flex items-center gap-1 justify-end">
                          <Lock className="w-3 h-3" /> Read-only
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={createOpen || !!editing}
        onOpenChange={(open) => {
          if (!open) { setCreateOpen(false); setEditing(null); setForm(blankForm); }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Shift" : "Add Shift"}</DialogTitle>
            <DialogDescription>
              Define a custom shift name and its timing. Duration is calculated automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Name *</Label>
              <Input
                placeholder="e.g., Morning, Late Night, Custom 4hr"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                data-testid="input-shift-name"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Start Time *</Label>
                <Input
                  type="time"
                  value={form.startTime}
                  onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                  data-testid="input-shift-start"
                />
              </div>
              <div className="space-y-2">
                <Label>End Time *</Label>
                <Input
                  type="time"
                  value={form.endTime}
                  onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  data-testid="input-shift-end"
                />
              </div>
            </div>
            {form.startTime && form.endTime && (
              <p className="text-sm text-muted-foreground">
                Duration: <span className="font-medium text-foreground">{calcHours(form.startTime, form.endTime)} hours</span>
              </p>
            )}
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                rows={2}
                placeholder="Optional notes about this shift"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                data-testid="input-shift-description"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setCreateOpen(false); setEditing(null); setForm(blankForm); }}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={createMutation.isPending || updateMutation.isPending}
              data-testid="button-save-shift"
            >
              {(createMutation.isPending || updateMutation.isPending) && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              {editing ? "Save Changes" : "Create Shift"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete shift?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove the shift "{deleting?.name}". If any active student is currently assigned to this shift, deletion will be blocked.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleting && deleteMutation.mutate(deleting.id)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
