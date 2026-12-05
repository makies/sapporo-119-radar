// Worker 全体で使う型

export type IncidentStatus = "active" | "today" | "yesterday";
export type IncidentCategory = "fire" | "rescue" | "alert" | "ambulance_support" | "other";
export type BriefingLevel = "safe" | "caution" | "warning" | "danger";

export interface IncidentMeta {
  label: string;
  short: string;
  key: IncidentCategory;
  color: string;
  icon: string;
  priority: number;
}

/** 出動情報ページからパースした1件 */
export interface Incident {
  id: string;
  status: IncidentStatus;
  day_label: string;
  jurisdiction: string;
  type: string;
  type_short: string;
  category: IncidentCategory;
  color: string;
  icon: string;
  priority: number;
  address: string;
  geocode_query: string;
  time: string;
  minutes_of_day: number;
}

export interface GeocodeEntry {
  lat: number;
  lng: number;
  matched_title: string;
  approximate: boolean;
}

export type GeocodedIncident = Incident & {
  lat: number | null;
  lng: number | null;
  matched_title: string | null;
  approximate: boolean;
};

export type IncidentWithDistance = GeocodedIncident & {
  distance_km: number | null;
  direction: string | null;
  in_radius: boolean;
};

export interface AmbulanceStatus {
  jurisdiction: string;
  today_count: number;
  active_ambulances: number;
}

export interface ScrapeResult {
  source_url: string;
  updated_at: string;
  /** 上流から取得した時刻（UNIX 秒） */
  fetched_at: number;
  today_label: string;
  yesterday_label: string;
  active: Incident[];
  today: Incident[];
  yesterday: Incident[];
  ambulance: AmbulanceStatus[];
  stats: Record<string, unknown>;
}

export interface Briefing {
  level: BriefingLevel;
  headline: string;
  summary: string;
  nearby_active_count: number;
  nearby_today_count: number;
  updated_at: string;
}

/** 国土地理院 AddressSearch のレスポンス要素（必要な部分のみ） */
export interface GsiAddressResult {
  geometry?: { coordinates?: unknown[] };
  properties?: { title?: string };
}
