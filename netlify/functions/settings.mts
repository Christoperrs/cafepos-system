import type { Config, Context } from "@netlify/functions";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import { recordAuditLog, requireAuth } from "../../server/auth.js";
import { errorResponse, jsonResponse, parseJsonBody } from "../../server/http.js";
import { parseNumericString } from "../../server/money.js";

const updateSettingsSchema = z.object({
  general: z
    .object({
      cafeName: z.string().trim().min(1).max(120).optional(),
      address: z.string().trim().min(1).max(300).optional(),
      phone: z.string().trim().min(1).max(40).optional(),
      email: z.string().trim().email().optional(),
      currency: z.enum(["USD", "EUR", "GBP", "JPY", "IDR"]).optional(),
      timezone: z.string().trim().min(1).max(80).optional(),
    })
    .optional(),
  tax: z
    .object({
      taxEnabled: z.boolean().optional(),
      taxRate: z.number().min(0).max(100).optional(),
      taxLabel: z.string().trim().min(1).max(60).optional(),
      taxInclusive: z.boolean().optional(),
    })
    .optional(),
  receipt: z
    .object({
      headerText: z.string().max(300).optional(),
      footerText: z.string().max(300).optional(),
      showLogo: z.boolean().optional(),
      showTaxDetails: z.boolean().optional(),
      showOrderNumber: z.boolean().optional(),
      printAutomatically: z.boolean().optional(),
    })
    .optional(),
  notifications: z
    .object({
      orderNotifications: z.boolean().optional(),
      lowStockAlerts: z.boolean().optional(),
      dailyReports: z.boolean().optional(),
      emailNotifications: z.boolean().optional(),
      soundEnabled: z.boolean().optional(),
    })
    .optional(),
});

function serializeSettings(row: typeof schema.storeSettings.$inferSelect) {
  return {
    general: {
      cafeName: row.cafeName,
      address: row.address,
      phone: row.phone,
      email: row.email,
      currency: row.currency,
      timezone: row.timezone,
    },
    tax: {
      taxEnabled: row.taxEnabled,
      taxRate: parseNumericString(row.taxRate),
      taxLabel: row.taxLabel,
      taxInclusive: row.taxInclusive,
    },
    receipt: {
      headerText: row.receiptHeaderText,
      footerText: row.receiptFooterText,
      showLogo: row.receiptShowLogo,
      showTaxDetails: row.receiptShowTaxDetails,
      showOrderNumber: row.receiptShowOrderNumber,
      printAutomatically: row.receiptPrintAutomatically,
    },
    notifications: {
      orderNotifications: row.notifyOrders,
      lowStockAlerts: row.notifyLowStock,
      dailyReports: row.notifyDailyReports,
      emailNotifications: row.notifyEmail,
      soundEnabled: row.notifySound,
    },
    updatedAt: row.updatedAt,
  };
}

export default async (req: Request, context: Context) => {
  try {
    const db = getDb();

    if (req.method === "GET") {
      await requireAuth(req, context);
      let [row] = await db
        .select()
        .from(schema.storeSettings)
        .where(eq(schema.storeSettings.id, 1))
        .limit(1);
      if (!row) {
        [row] = await db
          .insert(schema.storeSettings)
          .values({ id: 1 })
          .returning();
      }
      return jsonResponse({ settings: serializeSettings(row) });
    }

    if (req.method === "PUT" || req.method === "PATCH") {
      const admin = await requireAuth(req, context, ["admin"]);
      const body = await parseJsonBody(req, updateSettingsSchema);

      const updates: Partial<typeof schema.storeSettings.$inferInsert> = {
        updatedBy: admin.id,
        updatedAt: new Date(),
      };
      if (body.general) {
        if (body.general.cafeName !== undefined) updates.cafeName = body.general.cafeName;
        if (body.general.address !== undefined) updates.address = body.general.address;
        if (body.general.phone !== undefined) updates.phone = body.general.phone;
        if (body.general.email !== undefined) updates.email = body.general.email;
        if (body.general.currency !== undefined) updates.currency = body.general.currency;
        if (body.general.timezone !== undefined) updates.timezone = body.general.timezone;
      }
      if (body.tax) {
        if (body.tax.taxEnabled !== undefined) updates.taxEnabled = body.tax.taxEnabled;
        if (body.tax.taxRate !== undefined) {
          updates.taxRate = body.tax.taxRate.toFixed(2);
        }
        if (body.tax.taxLabel !== undefined) updates.taxLabel = body.tax.taxLabel;
        if (body.tax.taxInclusive !== undefined) {
          updates.taxInclusive = body.tax.taxInclusive;
        }
      }
      if (body.receipt) {
        if (body.receipt.headerText !== undefined) {
          updates.receiptHeaderText = body.receipt.headerText;
        }
        if (body.receipt.footerText !== undefined) {
          updates.receiptFooterText = body.receipt.footerText;
        }
        if (body.receipt.showLogo !== undefined) {
          updates.receiptShowLogo = body.receipt.showLogo;
        }
        if (body.receipt.showTaxDetails !== undefined) {
          updates.receiptShowTaxDetails = body.receipt.showTaxDetails;
        }
        if (body.receipt.showOrderNumber !== undefined) {
          updates.receiptShowOrderNumber = body.receipt.showOrderNumber;
        }
        if (body.receipt.printAutomatically !== undefined) {
          updates.receiptPrintAutomatically = body.receipt.printAutomatically;
        }
      }
      if (body.notifications) {
        if (body.notifications.orderNotifications !== undefined) {
          updates.notifyOrders = body.notifications.orderNotifications;
        }
        if (body.notifications.lowStockAlerts !== undefined) {
          updates.notifyLowStock = body.notifications.lowStockAlerts;
        }
        if (body.notifications.dailyReports !== undefined) {
          updates.notifyDailyReports = body.notifications.dailyReports;
        }
        if (body.notifications.emailNotifications !== undefined) {
          updates.notifyEmail = body.notifications.emailNotifications;
        }
        if (body.notifications.soundEnabled !== undefined) {
          updates.notifySound = body.notifications.soundEnabled;
        }
      }

      const [updated] = await db
        .insert(schema.storeSettings)
        .values({ id: 1, ...updates })
        .onConflictDoUpdate({
          target: schema.storeSettings.id,
          set: updates,
        })
        .returning();

      await recordAuditLog({
        userId: admin.id,
        action: "settings.updated",
        entityType: "store_settings",
        entityId: 1,
        details: body as Record<string, unknown>,
      });

      return jsonResponse({ settings: serializeSettings(updated) });
    }

    return jsonResponse(
      { error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported method" } },
      405
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: "/api/settings",
  method: ["GET", "PUT", "PATCH"],
};
