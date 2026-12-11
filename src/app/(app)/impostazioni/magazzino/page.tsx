import type { Metadata } from "next";
import { WarehouseSettings } from "@/components/impostazioni/warehouse-settings";

export const metadata: Metadata = { title: "Impostazioni magazzino" };

export default function WarehouseSettingsPage() {
  return <WarehouseSettings />;
}
