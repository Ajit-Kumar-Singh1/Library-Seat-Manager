import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import session from "express-session";
import bcrypt from "bcryptjs";
import { storage } from "./storage";
import { loginSchema } from "@shared/schema";
import { z } from "zod";
import connectPgSimple from "connect-pg-simple";
import { Pool as NeonPool } from "@neondatabase/serverless";
import pg from "pg";

const PgStore = connectPgSimple(session);

// Create appropriate pool based on database URL
function createSessionPool() {
  const dbUrl = process.env.DATABASE_URL || "";
  const isNeonUrl = dbUrl.includes('neon.tech') || dbUrl.includes('neon-');
  
  if (isNeonUrl) {
    return new NeonPool({ connectionString: dbUrl });
  } else {
    return new pg.Pool({ connectionString: dbUrl });
  }
}

declare module "express-session" {
  interface SessionData {
    userId: string;
  }
}

// Middleware to check if user is authenticated
function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
}

// Middleware to check if user is super admin
async function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  const user = await storage.getUser(req.session.userId);
  if (!user || user.role !== "super_admin") {
    return res.status(403).json({ message: "Forbidden - Super Admin access required" });
  }
  next();
}

// Middleware to check if user is admin or super admin
async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  const user = await storage.getUser(req.session.userId);
  if (!user || (user.role !== "admin" && user.role !== "super_admin")) {
    return res.status(403).json({ message: "Forbidden - Admin access required" });
  }
  next();
}

// Middleware to check if user has write permission for a specific page
function requireWriteAccess(path: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const user = await storage.getUser(req.session.userId);
    if (!user) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    
    // Super admin and admin always have write access
    if (user.role === "super_admin" || user.role === "admin") {
      return next();
    }
    
    // Check page-level permission for regular users
    const permissions = await storage.getUserPermissions(user.id);
    const menuItems = await storage.getAllMenuItems();
    const menuItem = menuItems.find(m => m.path === path);
    
    if (!menuItem) {
      return res.status(403).json({ message: "Forbidden - Page not found" });
    }
    
    const permission = permissions.find(p => p.menuItemId === menuItem.id);
    if (!permission || !permission.canWrite) {
      return res.status(403).json({ message: "Forbidden - Write access required" });
    }
    
    next();
  };
}

export async function registerRoutes(app: Express): Promise<Server> {
  // Setup session with PostgreSQL store
  const pool = createSessionPool();
  
  app.use(
    session({
      store: new PgStore({
        pool: pool as any,
        tableName: "sessions",
        createTableIfMissing: true,
      }),
      secret: process.env.SESSION_SECRET || "olms-secret-key-change-in-production",
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: process.env.NODE_ENV === "production",
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000, // 24 hours
      },
    })
  );

  // ================== AUTH ROUTES ==================
  
  // Login
  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = loginSchema.parse(req.body);
      
      const user = await storage.getUserByUsername(username);
      if (!user) {
        return res.status(401).json({ message: "Invalid username or password" });
      }

      const validPassword = await bcrypt.compare(password, user.password);
      if (!validPassword) {
        return res.status(401).json({ message: "Invalid username or password" });
      }

      if (!user.isActive) {
        return res.status(401).json({ message: "Account is inactive" });
      }

      // Library-level subscription check (does not apply to super_admin)
      if (user.role !== "super_admin" && user.libraryId) {
        const library = await storage.getLibrary(user.libraryId);
        if (!library) {
          return res.status(401).json({ message: "Library not found" });
        }
        if (!library.isActive) {
          return res.status(403).json({ message: "Your library is currently inactive. Please contact the administrator." });
        }
        if (library.subscriptionEndDate) {
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const endDate = new Date(library.subscriptionEndDate);
          if (endDate < today) {
            return res.status(403).json({
              message: `Your library's subscription expired on ${endDate.toLocaleDateString()}. Please contact the administrator to renew.`,
            });
          }
        }
      }

      req.session.userId = user.id;
      
      // Get user permissions
      const permissions = await storage.getUserPermissions(user.id);
      const menuItems = await storage.getAllMenuItems();
      
      const permissionData = permissions.map(p => {
        const menuItem = menuItems.find(m => m.id === p.menuItemId);
        return {
          menuItemId: p.menuItemId,
          canRead: p.canRead,
          canWrite: p.canWrite,
          path: menuItem?.path || "",
        };
      });

      const { password: _, ...userWithoutPassword } = user;
      res.json({ ...userWithoutPassword, permissions: permissionData });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid request data" });
      }
      console.error("Login error:", error);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Logout
  app.post("/api/auth/logout", (req, res) => {
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ message: "Failed to logout" });
      }
      res.clearCookie("connect.sid");
      res.json({ message: "Logged out successfully" });
    });
  });

  // Get current user
  app.get("/api/auth/user", async (req, res) => {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const user = await storage.getUser(req.session.userId);
    if (!user) {
      return res.status(401).json({ message: "User not found" });
    }

    // For non-super-admin users, enforce library subscription on every request.
    // If the library went inactive or the subscription expired while the user
    // was logged in, kill the session immediately.
    let librarySubscription:
      | { startDate: string | null; endDate: string | null; daysLeft: number | null; isActive: boolean; warningDays: number }
      | null = null;

    if (user.role !== "super_admin" && user.libraryId) {
      const library = await storage.getLibrary(user.libraryId);
      if (library) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        let daysLeft: number | null = null;
        if (library.subscriptionEndDate) {
          const end = new Date(library.subscriptionEndDate);
          daysLeft = Math.ceil((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        }

        const expired = daysLeft !== null && daysLeft < 0;
        if (!library.isActive || expired) {
          req.session.destroy(() => {});
          return res.status(401).json({
            message: !library.isActive
              ? "Your library is inactive. Please contact the administrator."
              : `Your library's subscription expired. Please contact the administrator to renew.`,
          });
        }

        librarySubscription = {
          startDate: library.subscriptionStartDate ?? null,
          endDate: library.subscriptionEndDate ?? null,
          daysLeft,
          isActive: library.isActive,
          warningDays: library.subscriptionWarningDays ?? 7,
        };
      }
    }

    const permissions = await storage.getUserPermissions(user.id);
    const menuItems = await storage.getAllMenuItems();
    
    const permissionData = permissions.map(p => {
      const menuItem = menuItems.find(m => m.id === p.menuItemId);
      return {
        menuItemId: p.menuItemId,
        canRead: p.canRead,
        canWrite: p.canWrite,
        path: menuItem?.path || "",
      };
    });

    const { password: _, ...userWithoutPassword } = user;
    res.json({ ...userWithoutPassword, permissions: permissionData, librarySubscription });
  });

  // ================== MENU ROUTES ==================
  
  app.get("/api/menu-items", requireAuth, async (req, res) => {
    try {
      const items = await storage.getAllMenuItems();
      res.json(items);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch menu items" });
    }
  });

  // ================== LIBRARY ROUTES ==================
  
  app.get("/api/libraries", requireAuth, async (req, res) => {
    try {
      const libraries = await storage.getAllLibraries();
      res.json(libraries);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch libraries" });
    }
  });

  app.post("/api/libraries/onboard", requireSuperAdmin, async (req, res) => {
    try {
      const library = await storage.onboardLibrary(req.body);
      res.json(library);
    } catch (error) {
      console.error("Onboarding error:", error);
      res.status(500).json({ message: "Failed to onboard library" });
    }
  });

  app.delete("/api/libraries/:id", requireSuperAdmin, async (req, res) => {
    try {
      await storage.deleteLibrary(parseInt(req.params.id));
      res.json({ message: "Library deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete library" });
    }
  });

  // ================== LIBRARY SUBSCRIPTION ROUTES (Super Admin) ==================

  // Update / set library subscription dates (super_admin only)
  app.patch("/api/libraries/:id/subscription", requireSuperAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { subscriptionStartDate, subscriptionEndDate, isActive, subscriptionWarningDays } = req.body || {};
      const updates: any = { modifiedOn: new Date() };
      if (subscriptionStartDate !== undefined) updates.subscriptionStartDate = subscriptionStartDate || null;
      if (subscriptionEndDate !== undefined) updates.subscriptionEndDate = subscriptionEndDate || null;
      if (typeof isActive === "boolean") updates.isActive = isActive;
      if (subscriptionWarningDays !== undefined) {
        const n = parseInt(subscriptionWarningDays);
        if (!Number.isFinite(n) || n < 1) {
          return res.status(400).json({ message: "Warning days must be a positive integer" });
        }
        updates.subscriptionWarningDays = n;
      }

      const updated = await storage.updateLibrary(id, updates);
      if (!updated) {
        return res.status(404).json({ message: "Library not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Library subscription update error:", error);
      res.status(500).json({ message: "Failed to update library subscription" });
    }
  });

  // Renew a library's subscription by extending the end date (super_admin only)
  app.post("/api/libraries/:id/subscription/renew", requireSuperAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { months } = req.body || {};
      const monthsToAdd = parseInt(months) || 1;

      const library = await storage.getLibrary(id);
      if (!library) {
        return res.status(404).json({ message: "Library not found" });
      }

      const today = new Date();
      const baseDate = library.subscriptionEndDate
        ? new Date(library.subscriptionEndDate)
        : today;
      const startFrom = baseDate >= today ? baseDate : today;
      const newEnd = new Date(startFrom);
      newEnd.setMonth(newEnd.getMonth() + monthsToAdd);

      const updated = await storage.updateLibrary(id, {
        subscriptionStartDate: library.subscriptionStartDate || today.toISOString().split("T")[0],
        subscriptionEndDate: newEnd.toISOString().split("T")[0],
        isActive: true,
        modifiedOn: new Date(),
      } as any);

      res.json(updated);
    } catch (error) {
      console.error("Library renew error:", error);
      res.status(500).json({ message: "Failed to renew library subscription" });
    }
  });

  // ================== USER ROUTES ==================
  
  app.get("/api/users/:libraryId?", requireAdmin, async (req, res) => {
    try {
      const libraryId = req.params.libraryId ? parseInt(req.params.libraryId) : null;
      const user = await storage.getUser(req.session.userId!);
      
      if (user?.role === "super_admin") {
        if (libraryId) {
          const users = await storage.getUsersByLibrary(libraryId);
          return res.json(users.map(u => ({ ...u, password: undefined })));
        }
        const users = await storage.getAllUsers();
        return res.json(users.map(u => ({ ...u, password: undefined })));
      }
      
      if (user?.libraryId) {
        const users = await storage.getUsersByLibrary(user.libraryId);
        return res.json(users.map(u => ({ ...u, password: undefined })));
      }
      
      res.json([]);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch users" });
    }
  });

  app.post("/api/users", requireAdmin, async (req, res) => {
    try {
      const user = await storage.createUser(req.body);
      const { password: _, ...userWithoutPassword } = user;
      res.json(userWithoutPassword);
    } catch (error) {
      console.error("Create user error:", error);
      res.status(500).json({ message: "Failed to create user" });
    }
  });

  app.patch("/api/users/:id", requireAdmin, async (req, res) => {
    try {
      const user = await storage.updateUser(req.params.id, req.body);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      const { password: _, ...userWithoutPassword } = user;
      res.json(userWithoutPassword);
    } catch (error) {
      res.status(500).json({ message: "Failed to update user" });
    }
  });

  app.delete("/api/users/:id", requireAdmin, async (req, res) => {
    try {
      await storage.deleteUser(req.params.id);
      res.json({ message: "User deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete user" });
    }
  });

  app.post("/api/users/:id/permissions", requireAdmin, async (req, res) => {
    try {
      await storage.setUserPermissions(req.params.id, req.body.permissions);
      res.json({ message: "Permissions updated" });
    } catch (error) {
      res.status(500).json({ message: "Failed to update permissions" });
    }
  });

  app.get("/api/users/:id/permissions", requireAuth, async (req, res) => {
    try {
      const permissions = await storage.getUserPermissions(req.params.id);
      res.json(permissions);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch permissions" });
    }
  });

  // ================== MENU ITEMS ROUTES ==================

  app.get("/api/menu-items", requireAuth, async (req, res) => {
    try {
      const menuItems = await storage.getAllMenuItems();
      res.json(menuItems);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch menu items" });
    }
  });

  // ================== SHIFT ROUTES ==================
  
  app.get("/api/shifts/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.status(400).json({ message: "Library ID required" });
      }
      const shifts = await storage.getShiftsByLibrary(libraryId);
      res.json(shifts);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch shifts" });
    }
  });

  function timeToMinutes(t: string): number | null {
    if (!/^\d{2}:\d{2}$/.test(t)) return null;
    const [h, m] = t.split(":").map(Number);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function calcShiftHours(start: string, end: string): number {
    const s = timeToMinutes(start)!;
    let e = timeToMinutes(end)!;
    if (e <= s) e += 24 * 60;
    return Math.round(((e - s) / 60) * 100) / 100;
  }

  app.post("/api/shifts", requireAuth, async (req, res) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const { libraryId, name, startTime, endTime, description } = req.body || {};
      const targetLib = user.role === "super_admin" ? libraryId : user.libraryId;
      if (!targetLib) return res.status(400).json({ message: "Library ID required" });
      if (!name || !startTime || !endTime) return res.status(400).json({ message: "Name, start time and end time are required" });
      if (timeToMinutes(startTime) === null || timeToMinutes(endTime) === null) {
        return res.status(400).json({ message: "Invalid time format. Use HH:MM (24h)" });
      }
      const totalHours = calcShiftHours(startTime, endTime);
      if (totalHours <= 0) return res.status(400).json({ message: "Shift duration must be greater than 0" });
      const created = await storage.createShift({
        libraryId: targetLib,
        name,
        startTime,
        endTime,
        totalHours: Math.max(1, Math.round(totalHours)),
        description: description || null,
        createdBy: user.username,
      } as any);
      res.json(created);
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to create shift" });
    }
  });

  app.patch("/api/shifts/:id", requireAuth, async (req, res) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const id = parseInt(req.params.id);
      const { name, startTime, endTime, description } = req.body || {};
      const updates: any = { modifiedBy: user.username };
      if (name !== undefined) updates.name = name;
      if (description !== undefined) updates.description = description;
      if (startTime !== undefined) {
        if (timeToMinutes(startTime) === null) return res.status(400).json({ message: "Invalid start time" });
        updates.startTime = startTime;
      }
      if (endTime !== undefined) {
        if (timeToMinutes(endTime) === null) return res.status(400).json({ message: "Invalid end time" });
        updates.endTime = endTime;
      }
      if (updates.startTime || updates.endTime) {
        const cur = (await storage.getShiftsByLibrary(user.libraryId || 0)).find(s => s.id === id);
        const s = updates.startTime ?? cur?.startTime;
        const e = updates.endTime ?? cur?.endTime;
        if (s && e) {
          const hrs = calcShiftHours(s, e);
          if (hrs <= 0) return res.status(400).json({ message: "Shift duration must be greater than 0" });
          updates.totalHours = Math.max(1, Math.round(hrs));
        }
      }
      const updated = await storage.updateShift(id, updates);
      if (!updated) return res.status(404).json({ message: "Shift not found" });
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to update shift" });
    }
  });

  app.delete("/api/shifts/:id", requireAuth, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const count = await storage.getShiftAllocationCount(id);
      if (count > 0) {
        return res.status(400).json({ message: `Cannot delete: ${count} active seat allocation(s) use this shift. Reassign students first.` });
      }
      const ok = await storage.deleteShift(id);
      if (!ok) return res.status(404).json({ message: "Shift not found" });
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to delete shift" });
    }
  });

  // ================== SEAT ROUTES ==================
  
  app.get("/api/seats/vacant/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      const shiftIdsParam = req.query.shiftIds as string;
      const shiftIds = shiftIdsParam ? JSON.parse(shiftIdsParam) : [];
      if (!libraryId || shiftIds.length === 0) {
        return res.json([]);
      }
      const seats = await storage.getVacantSeatsForShifts(libraryId, shiftIds);
      res.json(seats.map(s => ({ id: s.id, seatNumber: s.seatNumber })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch vacant seats" });
    }
  });

  app.get("/api/seats/grid/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.status(400).json({ message: "Library ID required" });
      }

      const library = await storage.getLibrary(libraryId);
      const shifts = await storage.getShiftsByLibrary(libraryId);
      const { seats, allocations } = await storage.getSeatGrid(libraryId);
      const students = await storage.getStudentsByLibrary(libraryId);

      // Build per-shift time intervals (handles overnight wrap as two segments).
      const toMin = (t: string): number | null => {
        if (!t) return null;
        const [hh, mm] = t.split(":").map((x) => parseInt(x, 10));
        if (isNaN(hh) || isNaN(mm)) return null;
        return hh * 60 + mm;
      };
      const toIntervals = (
        start: string,
        end: string,
      ): Array<[number, number]> => {
        const s = toMin(start);
        const e = toMin(end);
        if (s === null || e === null) return [];
        if (e > s) return [[s, e]];
        if (e === s) return [[s, s + 1440]];
        return [
          [s, 1440],
          [0, e],
        ];
      };
      const overlaps = (
        a: Array<[number, number]>,
        b: Array<[number, number]>,
      ): boolean => {
        for (const [s1, e1] of a) {
          for (const [s2, e2] of b) {
            if (s1 < e2 && s2 < e1) return true;
          }
        }
        return false;
      };

      const intervalsByShift = new Map<number, Array<[number, number]>>();
      for (const sh of shifts) {
        intervalsByShift.set(sh.id, toIntervals(sh.startTime, sh.endTime));
      }

      // For every shift X, find all OTHER shifts Y whose hours overlap X.
      const overlapMap = new Map<number, number[]>();
      for (const x of shifts) {
        const xi = intervalsByShift.get(x.id) || [];
        const overlapping: number[] = [];
        for (const y of shifts) {
          if (y.id === x.id) continue;
          const yi = intervalsByShift.get(y.id) || [];
          if (overlaps(xi, yi)) overlapping.push(y.id);
        }
        overlapMap.set(x.id, overlapping);
      }

      const baseAllocations = allocations.map((a) => {
        const seat = seats.find((s) => s.id === a.seatId);
        const student = a.studentId
          ? students.find((s) => s.id === a.studentId)
          : null;
        return {
          seatId: a.seatId,
          seatNumber: seat?.seatNumber || 0,
          status: a.status as "vacant" | "occupied" | "blocked",
          gender: a.gender as string | null,
          studentName: student?.studentName || undefined,
          studentId: student?.studentId || undefined,
          shiftId: a.shiftId,
          viaOverlap: false,
        };
      });

      // For every real "occupied" allocation in shift X for seat S, add
      // synthetic occupied entries for every shift Y that overlaps X (only if
      // Y doesn't already have its own real allocation for S). This makes the
      // grid show the seat as occupied when filtered by Y, even though Y is
      // a brand-new custom shift with no rows of its own.
      const realKey = (shiftId: number, seatId: number) =>
        `${shiftId}:${seatId}`;
      const realAllocSet = new Set<string>();
      for (const a of baseAllocations) {
        realAllocSet.add(realKey(a.shiftId, a.seatId));
      }

      const synthetic: typeof baseAllocations = [];
      for (const a of baseAllocations) {
        if (a.status !== "occupied") continue;
        const overlappingShiftIds = overlapMap.get(a.shiftId) || [];
        for (const otherShiftId of overlappingShiftIds) {
          if (realAllocSet.has(realKey(otherShiftId, a.seatId))) continue;
          synthetic.push({
            ...a,
            shiftId: otherShiftId,
            viaOverlap: true,
          });
        }
      }

      res.json({
        totalSeats: library?.totalSeats || 0,
        shifts,
        allocations: [...baseAllocations, ...synthetic],
      });
    } catch (error) {
      console.error("Seat grid error:", error);
      res.status(500).json({ message: "Failed to fetch seat grid" });
    }
  });

  // ================== STUDENT ROUTES ==================
  
  app.get("/api/students/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const students = await storage.getStudentsByLibrary(libraryId);
      res.json(students);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch students" });
    }
  });

  app.get("/api/students/recent/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const students = await storage.getRecentStudents(libraryId);
      res.json(students);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch recent students" });
    }
  });

  app.get("/api/students/search/:libraryId/:query", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      const query = req.params.query;
      if (!libraryId || !query) {
        return res.json([]);
      }
      const students = await storage.searchStudents(libraryId, query);
      
      // Get subscription data for each student
      const studentsWithSubs = await Promise.all(students.map(async (student) => {
        const subscription = await storage.getActiveSubscriptionByStudent(student.id);
        const seats = await storage.getSeatsByLibrary(libraryId);
        const seat = subscription ? seats.find(s => s.id === subscription.seatId) : null;
        return {
          ...student,
          subscription,
          seatNumber: seat?.seatNumber,
        };
      }));
      
      res.json(studentsWithSubs);
    } catch (error) {
      res.status(500).json({ message: "Failed to search students" });
    }
  });

  app.post("/api/students", requireAuth, requireWriteAccess("/register-student"), async (req, res) => {
    try {
      const { 
        libraryId, shiftIds, seatId, planStartDate, planEndDate, paymentDate,
        subscriptionCost, discount, securityDeposit,
        paymentMode, cashAmount, onlineAmount, transactionId,
        ...studentData 
      } = req.body;
      
      // Validate seat is still vacant for all selected shifts
      const vacantSeats = await storage.getVacantSeatsForShifts(libraryId, shiftIds);
      const isVacant = vacantSeats.some(s => s.id === seatId);
      if (!isVacant) {
        return res.status(400).json({ 
          message: "Selected seat is no longer available for the chosen shifts. Please select another seat." 
        });
      }
      
      // Generate student ID
      const studentId = await storage.generateStudentId(libraryId);
      
      // Create student
      const student = await storage.createStudent({
        ...studentData,
        libraryId,
        studentId,
        admissionDate: studentData.admissionDate,
        createdBy: req.session.userId,
      });

      // Get shifts for time range
      const allShifts = await storage.getShiftsByLibrary(libraryId);
      const selectedShifts = allShifts.filter(s => shiftIds.includes(s.id));
      const totalHours = selectedShifts.reduce((sum, s) => sum + s.totalHours, 0);
      const shiftStart = selectedShifts.sort((a, b) => a.startTime.localeCompare(b.startTime))[0]?.startTime || "06:00";
      const shiftEnd = selectedShifts.sort((a, b) => b.endTime.localeCompare(a.endTime))[0]?.endTime || "12:00";

      // Calculate payment amounts
      const cost = parseFloat(subscriptionCost || "0");
      const cash = parseFloat(cashAmount || "0");
      const online = parseFloat(onlineAmount || "0");
      const paid = paymentMode === "both" ? cash + online : (paymentMode === "cash" ? cash : online);
      const disc = parseFloat(discount || "0");
      const security = parseFloat(securityDeposit || "0");
      const pending = Math.max(0, cost - paid - disc);

      const subscription = await storage.createSubscription({
        libraryId,
        studentId: student.id,
        seatId,
        planName: `${totalHours}h Plan`,
        shiftIds: JSON.stringify(shiftIds),
        totalHours,
        shiftStart,
        shiftEnd,
        planStartDate,
        planEndDate,
        subscriptionCost: String(cost),
        paidAmount: "0",
        discount: String(disc),
        pendingAmount: String(cost - disc),
        securityDeposit: String(security),
        status: "active",
        createdBy: req.session.userId,
      });

      // Create seat allocations for each selected shift
      for (const shiftId of shiftIds) {
        await storage.createSeatAllocation({
          seatId,
          shiftId,
          studentId: student.id,
          status: "occupied",
          gender: studentData.gender,
          createdBy: req.session.userId,
        });
      }

      // ✅ Normalize paymentDate once
      const normalizedPaymentDate =
        typeof paymentDate === "string" && paymentDate
          ? paymentDate // yyyy-mm-dd from UI
          : new Date().toISOString().split("T")[0];

      // Create single payment record with breakdown for all payment modes
      if (paid > 0) {
        await storage.createPayment({
          libraryId,
          studentId: student.id,
          subscriptionId: subscription.id,
          amount: String(paid),
          cashAmount: String(cash),
          onlineAmount: String(online),
          paymentDate: normalizedPaymentDate,
          paymentMode: paymentMode || "cash",
          transactionId: (paymentMode === "online" || paymentMode === "both") ? (transactionId || undefined) : undefined,
          status: "completed",
          createdBy: req.session.userId,
        });
      }

      res.json({ student, subscription });
    } catch (error) {
      console.error("Create student error:", error);
      res.status(500).json({ message: "Failed to register student" });
    }
  });

  app.patch("/api/students/:id", requireAuth, requireWriteAccess("/manage-students"), async (req, res) => {
    try {

      const {
        changeSeat,
        newSeatId,
      } = req.body;

      // ✅ If seat change requested, basic validation
      if (changeSeat && !newSeatId) {
        return res.status(400).json({ message: "New seat is required for seat change" });
      }

      const student = await storage.updateStudent(parseInt(req.params.id), {
        ...req.body,
        modifiedBy: req.session.userId,
      });
      res.json(student);
    } catch (error) {
      res.status(500).json({ message: "Failed to update student" });
    }
  });

  
  // ================== SUBSCRIPTION ROUTES ==================
  
  app.get("/api/subscriptions/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const subscriptions = await storage.getSubscriptionsByLibrary(libraryId);
      
      // Enrich with student, seat and payment info
      const students = await storage.getStudentsByLibrary(libraryId);
      const seats = await storage.getSeatsByLibrary(libraryId);
      const payments = await storage.getPaymentsByLibrary(libraryId);
      
      const enriched = subscriptions.map(sub => {
        const student = students.find(s => s.id === sub.studentId);
        const seat = seats.find(s => s.id === sub.seatId);
        // Get the first payment for this subscription to determine initial payment mode
        const subPayments = payments.filter(p => p.subscriptionId === sub.id).sort(
          (a, b) => new Date(a.paymentDate).getTime() - new Date(b.paymentDate).getTime()
        );
        const firstPayment = subPayments[0];
        return {
          ...sub,
          studentName: student?.studentName || "",
          studentIdCode: student?.studentId || "",
          seatNumber: seat?.seatNumber || 0,
          paymentMode: firstPayment?.paymentMode || null,
          cashAmount: firstPayment?.cashAmount || "0",
          onlineAmount: firstPayment?.onlineAmount || "0",
        };
      });
      
      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch subscriptions" });
    }
  });

  app.post("/api/subscriptions/:subscriptionId/renew", requireAuth, requireWriteAccess("/manage-subscriptions"), async (req, res) => {
    try {
      const subscriptionId = parseInt(req.params.subscriptionId);
      const { libraryId, planStartDate, planEndDate, subscriptionCost, paidAmount, discount, securityDeposit } = req.body;
      
      // Get the existing subscription
      const existingSub = await storage.getSubscription(subscriptionId);
      if (!existingSub) {
        return res.status(404).json({ message: "Subscription not found" });
      }

      // Get student info for gender
      const student = await storage.getStudentById(existingSub.studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      const cost = parseFloat(subscriptionCost || "0");
      const paid = parseFloat(paidAmount || "0");
      const disc = parseFloat(discount || "0");
      const security = parseFloat(securityDeposit || "0");
      const pending = Math.max(0, cost - paid - disc);

      // Delete existing seat allocations for this student
      await storage.deleteSeatAllocationsForStudent(existingSub.studentId);

      // Create new subscription (keeping same seat, shifts, etc.)
      // paidAmount starts at 0 and will be updated by payment creation
      const subscription = await storage.renewSubscription(existingSub.studentId, {
        libraryId: existingSub.libraryId,
        studentId: existingSub.studentId,
        seatId: existingSub.seatId,
        planName: existingSub.planName,
        shiftIds: existingSub.shiftIds,
        totalHours: existingSub.totalHours,
        shiftStart: existingSub.shiftStart,
        shiftEnd: existingSub.shiftEnd,
        planStartDate,
        planEndDate,
        subscriptionCost: String(cost),
        paidAmount: "0",
        discount: String(disc),
        pendingAmount: String(cost - disc),
        securityDeposit: String(security),
        status: "active",
        createdBy: req.session.userId,
      });

      // Mark old subscription as renewed AND inactive
      await storage.updateSubscription(subscriptionId, {
        status: "renewed",
        isActive: false,
        modifiedBy: req.session.userId,
      });

      // Recreate seat allocations for renewed subscription
      const shiftIds = JSON.parse(existingSub.shiftIds || "[]");
      for (const shiftId of shiftIds) {
        await storage.createSeatAllocation({
          seatId: existingSub.seatId,
          shiftId,
          studentId: existingSub.studentId,
          status: "occupied",
          gender: student.gender,
          createdBy: req.session.userId,
        });
      }

      const normalizedPaymentDate =
        typeof req.body.paymentDate === "string" && req.body.paymentDate
          ? req.body.paymentDate // yyyy-mm-dd from UI
          : new Date().toISOString().split("T")[0];


      if (paid > 0) {
        await storage.createPayment({
          libraryId: existingSub.libraryId,
          studentId: existingSub.studentId,
          subscriptionId: subscription.id,
          amount: String(paid),
          // paymentDate: planStartDate,
          paymentDate: normalizedPaymentDate,
          paymentMode: "cash",
          status: "completed",
          createdBy: req.session.userId,
        });
      }

      res.json(subscription);
    } catch (error) {
      console.error("Renew subscription error:", error);
      res.status(500).json({ message: "Failed to renew subscription" });
    }
  });

  app.patch("/api/subscriptions/:id/cancel", requireAuth, requireWriteAccess("/manage-subscriptions"), async (req, res) => {
    try {
      await storage.cancelSubscription(parseInt(req.params.id));
      res.json({ message: "Subscription cancelled" });
    } catch (error) {
      res.status(500).json({ message: "Failed to cancel subscription" });
    }
  });

  app.patch("/api/subscriptions/:id/close", requireAuth, requireWriteAccess("/manage-subscriptions"), async (req, res) => {
    try {
      await storage.closeSubscription(parseInt(req.params.id));
      res.json({ message: "Subscription closed successfully" });
    } catch (error) {
      res.status(500).json({ message: "Failed to close subscription" });
    }
  });

  // ================== PAYMENT ROUTES ==================
  
  app.get("/api/payments/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const payments = await storage.getPaymentsByLibrary(libraryId);
      
      const students = await storage.getStudentsByLibrary(libraryId);
      const subscriptions = await storage.getSubscriptionsByLibrary(libraryId);
      const seats = await storage.getSeatsByLibrary(libraryId);
      
      const enriched = payments.map(p => {
        const student = students.find(s => s.id === p.studentId);
        const subscription = subscriptions.find(s => s.id === p.subscriptionId);
        const seat = subscription ? seats.find(s => s.id === subscription.seatId) : null;
        return {
          ...p,
          studentName: student?.studentName || "",
          studentId: student?.studentId || "",
          seatNumber: seat?.seatNumber || 0,
        };
      });
      
      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payments" });
    }
  });

  app.get("/api/payments/summary/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json({ totalRevenue: 0, monthlyRevenue: 0, paymentCount: 0, averagePayment: 0 });
      }
      const summary = await storage.getPaymentsSummary(libraryId);
      res.json(summary);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payment summary" });
    }
  });

  app.post("/api/payments", requireAuth, requireWriteAccess("/manage-subscriptions"), async (req, res) => {
    try {

          const normalizedPaymentDate =
          typeof req.body.paymentDate === "string" && req.body.paymentDate
            ? req.body.paymentDate
            : new Date().toISOString().split("T")[0];

      const payment = await storage.createPayment({
        ...req.body,
        paymentDate: normalizedPaymentDate, 
        createdBy: req.session.userId,
      });
      res.json(payment);
    } catch (error) {
      console.error("Create payment error:", error);
      res.status(500).json({ message: "Failed to create payment" });
    }
  });

  // ================== EXPENSE ROUTES ==================
  
  app.get("/api/expenses/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const expenses = await storage.getExpensesByLibrary(libraryId);
      res.json(expenses);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch expenses" });
    }
  });

  app.post("/api/expenses", requireAuth, requireWriteAccess("/expense-tracker"), async (req, res) => {
    try {
      const expense = await storage.createExpense({
        ...req.body,
        createdBy: req.session.userId,
      });
      res.json(expense);
    } catch (error) {
      console.error("Create expense error:", error);
      res.status(500).json({ message: "Failed to create expense" });
    }
  });

  app.delete("/api/expenses/:id", requireAuth, requireWriteAccess("/expense-tracker"), async (req, res) => {
    try {
      await storage.deleteExpense(parseInt(req.params.id));
      res.json({ message: "Expense deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete expense" });
    }
  });

  // ================== DASHBOARD ROUTES ==================
  
  app.get("/api/dashboard/stats/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json({});
      }
      const stats = await storage.getDashboardStats(libraryId);
      res.json(stats);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch dashboard stats" });
    }
  });

  app.get("/api/dashboard/payment-overview/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const overview = await storage.getPaymentOverview(libraryId);
      res.json(overview);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payment overview" });
    }
  });

  app.get("/api/dashboard/recent-expenses/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const expenses = await storage.getRecentExpenses(libraryId);
      res.json(expenses);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch recent expenses" });
    }
  });

  app.get("/api/dashboard/recent-payments/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const payments = await storage.getRecentPayments(libraryId);
      res.json(payments);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch recent payments" });
    }
  });

  app.get("/api/dashboard/upcoming-renewals/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const renewals = await storage.getUpcomingRenewals(libraryId);
      res.json(renewals);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch upcoming renewals" });
    }
  });

  app.get("/api/dashboard/students-with-due/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const students = await storage.getStudentsWithDue(libraryId);
      res.json(students);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch students with due" });
    }
  });

  app.get("/api/dashboard/peak-days/:libraryId", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      if (!libraryId) {
        return res.json([]);
      }
      const peakDays = await storage.getPeakPaymentDays(libraryId);
      res.json(peakDays);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch peak days" });
    }
  });

  // ================== REPORTS ROUTES ==================
  
  app.get("/api/reports/config", requireAuth, async (req, res) => {
    try {
      const config = await storage.getReportsConfig();
      res.json(config);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch reports config" });
    }
  });

  app.get("/api/reports/data/:libraryId/:reportKey", requireAuth, async (req, res) => {
    try {
      const libraryId = parseInt(req.params.libraryId);
      const reportKey = req.params.reportKey;
      const status = (req.query.status as string) || "";
      
      if (!libraryId || !reportKey) {
        return res.json([]);
      }
      
      const data = await storage.getReportData(libraryId, reportKey, { status });
      res.json(data);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch report data" });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
