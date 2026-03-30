import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { Resend } from "resend";
import cron from "node-cron";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const supabaseUrl = process.env.VITE_SUPABASE_URL || "";
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
const supabase = createClient(supabaseUrl, supabaseKey);

const resend = new Resend(process.env.RESEND_API_KEY);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Cron endpoint for Vercel/Manual trigger
  app.get("/api/cron", async (req, res) => {
    // Basic security check (optional but recommended for Vercel Cron)
    // if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    //   return res.status(401).end('Unauthorized');
    // }

    try {
      await checkReminders();
      res.json({ status: "success", message: "Reminders checked" });
    } catch (error: any) {
      res.status(500).json({ status: "error", message: error.message });
    }
  });

  // Function to check reminders
  async function checkReminders() {
    if (!supabaseUrl || !supabaseKey) {
      console.error("Cron: Supabase credentials missing. Skipping reminder check.");
      return;
    }

    console.log("Checking for reminders...");
    const now = new Date().toISOString();
    
    const { data: reminders, error } = await supabase
      .from("reminders")
      .select(`
        *,
        profiles:user_id (
          email
        )
      `)
      .eq("completed", false)
      .eq("email_sent", false)
      .lte("due_date", now);

    if (error) {
      console.error("--- CRON ERROR: FETCHING REMINDERS FAILED ---");
      console.error("Message:", error.message);
      return;
    }

    if (!reminders || reminders.length === 0) {
      console.log("No reminders due.");
      return;
    }

    for (const reminder of reminders) {
      try {
        if (!process.env.RESEND_API_KEY) {
          console.warn("Cron: Skipping email for reminder %s because RESEND_API_KEY is not configured.", reminder.id);
          continue;
        }

        const recipientEmail = (reminder.profiles as any)?.email;
        if (!recipientEmail) {
          console.warn("Cron: No email address found for user associated with reminder %s.", reminder.id);
          continue;
        }

        console.log(`Sending email to ${recipientEmail} for reminder: ${reminder.title}`);

        await resend.emails.send({
          from: process.env.EMAIL_FROM || "onboarding@resend.dev",
          to: recipientEmail,
          subject: `Reminder: ${reminder.title}`,
          html: `
            <div style="font-family: sans-serif; padding: 20px; color: #1e293b;">
              <h1 style="color: #4f46e5;">Reminder Alert</h1>
              <p>This is a reminder for your task:</p>
              <div style="background: #f1f5f9; padding: 15px; border-radius: 8px; border-left: 4px solid #4f46e5;">
                <h2 style="margin: 0;">${reminder.title}</h2>
                <p style="margin: 5px 0 0 0; opacity: 0.7;">Due: ${new Date(reminder.due_date).toLocaleString()}</p>
                ${reminder.description ? `<p style="margin: 10px 0 0 0;">${reminder.description}</p>` : ''}
              </div>
              <p style="margin-top: 20px; font-size: 12px; color: #94a3b8;">Sent by Modern Reminders App</p>
            </div>
          `,
        });

        // Mark as sent
        await supabase
          .from("reminders")
          .update({ email_sent: true })
          .eq("id", reminder.id);
          
        console.log(`Email sent successfully for reminder: ${reminder.id}`);
      } catch (mailError) {
        console.error(`Failed to send email for reminder ${reminder.id}:`, mailError);
      }
    }
  }

  // Local cron job for local development
  if (process.env.NODE_ENV !== "production") {
    cron.schedule("* * * * *", checkReminders);
  }

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();