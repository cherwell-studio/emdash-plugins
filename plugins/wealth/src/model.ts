import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { loadSettings } from "@cherwell/emdash-kit";

// ── Records ────────────────────────────────────────────────────────────────

export type PlanStatus = "draft" | "active" | "archived";
export type Severity = "error" | "warning" | "info";

/** A savings goal inside a plan. Targets are in today's money, not inflated. */
export interface Goal {
	id: string;
	name: string;
	targetMinor: number;
	targetYear: number;
}

export interface Review {
	reviewedOn: string;
	note: string;
}

/**
 * A financial plan for one organisation in the CRM. Money is stored in minor
 * units (hundredths of the currency); rates are percentages, not fractions.
 */
export interface Plan {
	/** The CRM organisation's id. One plan per organisation. */
	orgId: string;
	/** The client's name when the plan was created, for lists. The CRM holds the record. */
	clientName: string;
	clientNameKey: string;
	status: PlanStatus;
	age: number;
	retireAge: number;
	annualIncomeMinor: number;
	annualExpensesMinor: number;
	annualSavingsMinor: number;
	cashMinor: number;
	investmentsMinor: number;
	otherAssetsMinor: number;
	debtsMinor: number;
	/** Weighted annual interest rate on the debts (%), 0 when there are none. */
	debtRate: number;
	goals: Goal[];
	nextReviewOn: string;
	lastReviewedOn: string | null;
	/** Newest first, at most REVIEW_HISTORY reviews kept. */
	reviews: Review[];
	createdAt: string;
	updatedAt: string;
}

export const MAX_GOALS = 8;
export const REVIEW_HISTORY = 12;

export const plans = (ctx: PluginContext) => (ctx.storage as Record<string, StorageCollection<unknown>>).plans as StorageCollection<Plan>;

// ── Settings ───────────────────────────────────────────────────────────────

export const SETTINGS = {
	crmKey: "",
	currency: "GBP",
	returnRate: 5.5,
	inflationRate: 2.5,
	withdrawalRate: 4,
	emergencyMonths: 6,
	targetSavingsRate: 15,
	highDebtRate: 8,
	reviewMonths: 12,
	timeZone: "UTC",
};
export type Settings = typeof SETTINGS;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Settings with defaults, numbers clamped to their ranges, a valid currency and a known time zone. */
export async function settings(ctx: PluginContext): Promise<Settings> {
	const s = await loadSettings(ctx, SETTINGS);
	s.returnRate = clamp(s.returnRate, 0, 20);
	s.inflationRate = clamp(s.inflationRate, 0, 20);
	s.withdrawalRate = clamp(s.withdrawalRate, 1, 20);
	s.emergencyMonths = Math.round(clamp(s.emergencyMonths, 1, 24));
	s.targetSavingsRate = clamp(s.targetSavingsRate, 0, 100);
	s.highDebtRate = clamp(s.highDebtRate, 0, 100);
	s.reviewMonths = Math.round(clamp(s.reviewMonths, 1, 60));
	s.currency = s.currency.trim().toUpperCase();
	if (!/^[A-Z]{3}$/.test(s.currency)) s.currency = "GBP";
	if (!validTimeZone(s.timeZone)) s.timeZone = "UTC";
	return s;
}

// ── Conversions ────────────────────────────────────────────────────────────

/** Major units (as entered) to minor units. */
export const toMinor = (v: number) => Math.round(v * 100);
/** Minor units to major units, for form fields and charts. */
export const fromMinor = (v: number) => v / 100;
/** A percentage rate kept to two decimal places. */
export const roundRate = (v: number) => Math.round(v * 100) / 100;
export const nameKey = (s: string) => s.normalize("NFKC").trim().toLowerCase();

// ── Dates ──────────────────────────────────────────────────────────────────

export function validTimeZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/** Today's date (YYYY-MM-DD), in a time zone when given (UTC otherwise). */
export function today(now = new Date(), timeZone = "UTC"): string {
	if (timeZone === "UTC" || !validTimeZone(timeZone)) return now.toISOString().slice(0, 10);
	const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
	return `${parts.year}-${parts.month}-${parts.day}`;
}

/** A real calendar date in YYYY-MM-DD form (not 2026-02-30 or 2026-13-01). */
export function isDay(v: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
	const d = new Date(`${v}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDays(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return today(d);
}

export function addMonths(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	const want = d.getUTCDate();
	d.setUTCDate(1);
	d.setUTCMonth(d.getUTCMonth() + n);
	const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
	d.setUTCDate(Math.min(want, last));
	return today(d);
}
