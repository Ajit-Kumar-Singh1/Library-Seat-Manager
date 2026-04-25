import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Library, BookOpen, Users, BarChart3, Shield, ArrowRight } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";

export default function Home() {
  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-br from-background via-background to-accent/20">
      <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-background/60 backdrop-blur sticky top-0 z-10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-primary rounded-lg flex items-center justify-center shadow">
            <Library className="w-5 h-5 text-primary-foreground" />
          </div>
          <div className="flex flex-col">
            <span className="font-semibold text-sm leading-tight">Optimus Library</span>
            <span className="text-xs text-muted-foreground leading-tight">Management System</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <Link href="/login">
            <Button data-testid="button-header-signin">Sign In</Button>
          </Link>
        </div>
      </header>

      <main className="flex-1">
        <section className="px-6 py-20 max-w-5xl mx-auto text-center">
          <h1 className="text-4xl md:text-6xl font-bold tracking-tight mb-6">
            Optimus Library
            <span className="block text-primary">Management System</span>
          </h1>
          <p className="text-lg md:text-xl text-muted-foreground max-w-2xl mx-auto mb-8">
            A complete platform to run your library — manage students, seats,
            subscriptions, payments, and reports in one place.
          </p>
          <div className="flex items-center justify-center gap-3">
            <Link href="/login">
              <Button size="lg" className="h-12 px-8" data-testid="button-hero-signin">
                Sign In <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </Link>
          </div>
        </section>

        <section className="px-6 pb-20 max-w-6xl mx-auto grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: Users, title: "Student Management", desc: "Register, update, and track every student's seat and subscription." },
            { icon: BookOpen, title: "Seat & Shifts", desc: "Visual seat grid with shift-based allocation and vacancy tracking." },
            { icon: BarChart3, title: "Reports & Insights", desc: "Daily, weekly and monthly reports for revenue, expenses and renewals." },
            { icon: Shield, title: "Multi-Library", desc: "Manage multiple libraries from one super-admin account." },
          ].map(({ icon: Icon, title, desc }) => (
            <div key={title} className="rounded-xl border border-border bg-card p-6 shadow-sm hover-elevate">
              <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center mb-4">
                <Icon className="w-5 h-5" />
              </div>
              <h3 className="font-semibold mb-1">{title}</h3>
              <p className="text-sm text-muted-foreground">{desc}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground">
        © {new Date().getFullYear()} Optimus Library Management System
      </footer>
    </div>
  );
}
