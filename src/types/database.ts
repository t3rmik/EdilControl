/**
 * Tipi del database Supabase, GENERATI da `npm run db:types` a partire dalle
 * migrazioni in `supabase/migrations`. Non modificare a mano.
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      activities: {
        Row: {
          id: string;
          organization_id: string;
          site_id: string;
          title: string;
          category: string;
          description: string;
          assignee_id: string | null;
          start_date: string;
          due_date: string;
          status: string;
          priority: string;
          progress: number;
          planned_hours: number;
          actual_hours: number;
          notes: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          site_id: string;
          title: string;
          category: string;
          description?: string;
          assignee_id?: string | null;
          start_date: string;
          due_date: string;
          status?: string;
          priority?: string;
          progress?: number;
          planned_hours?: number;
          actual_hours?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          site_id?: string;
          title?: string;
          category?: string;
          description?: string;
          assignee_id?: string | null;
          start_date?: string;
          due_date?: string;
          status?: string;
          priority?: string;
          progress?: number;
          planned_hours?: number;
          actual_hours?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "activities_assignee_id_fkey";
            columns: ["assignee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_assignee_id_same_org";
            columns: ["organization_id", "assignee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "activities_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activities_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      audit_logs: {
        Row: {
          id: number;
          organization_id: string;
          at: string;
          profile_id: string | null;
          action: string;
          entity_type: string;
          entity_id: string | null;
          summary: string;
          details: Json | null;
        };
        Insert: {
          id?: number;
          organization_id: string;
          at?: string;
          profile_id?: string | null;
          action: string;
          entity_type: string;
          entity_id?: string | null;
          summary?: string;
          details?: Json | null;
        };
        Update: {
          id?: number;
          organization_id?: string;
          at?: string;
          profile_id?: string | null;
          action?: string;
          entity_type?: string;
          entity_id?: string | null;
          summary?: string;
          details?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: "audit_logs_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "audit_logs_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "audit_logs_profile_id_same_org";
            columns: ["organization_id", "profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      daily_report_incidents: {
        Row: {
          report_id: string;
          organization_id: string;
          occurred: boolean;
          description: string;
        };
        Insert: {
          report_id: string;
          organization_id: string;
          occurred?: boolean;
          description?: string;
        };
        Update: {
          report_id?: string;
          organization_id?: string;
          occurred?: boolean;
          description?: string;
        };
        Relationships: [
          {
            foreignKeyName: "daily_report_incidents_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_incidents_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_incidents_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      daily_report_materials: {
        Row: {
          id: string;
          report_id: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          source: string;
          warehouse_id: string | null;
          movement_id: string | null;
          employee_id: string | null;
        };
        Insert: {
          id?: string;
          report_id: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          source: string;
          warehouse_id?: string | null;
          movement_id?: string | null;
          employee_id?: string | null;
        };
        Update: {
          id?: string;
          report_id?: string;
          organization_id?: string;
          product_id?: string;
          quantity?: number;
          source?: string;
          warehouse_id?: string | null;
          movement_id?: string | null;
          employee_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "daily_report_materials_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_materials_movement_id_fkey";
            columns: ["movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_materials_movement_id_same_org";
            columns: ["organization_id", "movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_materials_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_materials_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_materials_product_id_same_org";
            columns: ["organization_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_materials_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_materials_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_materials_warehouse_id_fkey";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_materials_warehouse_id_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      daily_report_workers: {
        Row: {
          report_id: string;
          employee_id: string;
          organization_id: string;
          hours: number;
        };
        Insert: {
          report_id: string;
          employee_id: string;
          organization_id: string;
          hours: number;
        };
        Update: {
          report_id?: string;
          employee_id?: string;
          organization_id?: string;
          hours?: number;
        };
        Relationships: [
          {
            foreignKeyName: "daily_report_workers_employee_id_fkey";
            columns: ["employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_workers_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_workers_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_workers_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_workers_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      daily_report_works: {
        Row: {
          id: string;
          report_id: string;
          organization_id: string;
          position: number;
          description: string;
          activity_id: string | null;
          quantity: number | null;
          unit: string;
        };
        Insert: {
          id?: string;
          report_id: string;
          organization_id: string;
          position?: number;
          description?: string;
          activity_id?: string | null;
          quantity?: number | null;
          unit?: string;
        };
        Update: {
          id?: string;
          report_id?: string;
          organization_id?: string;
          position?: number;
          description?: string;
          activity_id?: string | null;
          quantity?: number | null;
          unit?: string;
        };
        Relationships: [
          {
            foreignKeyName: "daily_report_works_activity_id_fkey";
            columns: ["activity_id"];
            isOneToOne: false;
            referencedRelation: "activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_works_activity_id_same_org";
            columns: ["organization_id", "activity_id"];
            isOneToOne: false;
            referencedRelation: "activities";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_report_works_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_works_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_report_works_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      daily_reports: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          site_id: string;
          date: string;
          author_id: string | null;
          weather: string;
          temperature: number | null;
          problems: string;
          delays: string;
          notes: string;
          status: string;
          rejection_reason: string;
          submitted_at: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          site_id: string;
          date: string;
          author_id?: string | null;
          weather: string;
          temperature?: number | null;
          problems?: string;
          delays?: string;
          notes?: string;
          status?: string;
          rejection_reason?: string;
          submitted_at?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          site_id?: string;
          date?: string;
          author_id?: string | null;
          weather?: string;
          temperature?: number | null;
          problems?: string;
          delays?: string;
          notes?: string;
          status?: string;
          rejection_reason?: string;
          submitted_at?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "daily_reports_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_reports_author_id_same_org";
            columns: ["organization_id", "author_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_reports_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_reports_reviewed_by_fkey";
            columns: ["reviewed_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_reports_reviewed_by_same_org";
            columns: ["organization_id", "reviewed_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "daily_reports_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "daily_reports_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      document_counters: {
        Row: {
          organization_id: string;
          key: string;
          year: number;
          value: number;
        };
        Insert: {
          organization_id: string;
          key: string;
          year: number;
          value?: number;
        };
        Update: {
          organization_id?: string;
          key?: string;
          year?: number;
          value?: number;
        };
        Relationships: [
          {
            foreignKeyName: "document_counters_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      documents: {
        Row: {
          id: string;
          organization_id: string;
          name: string;
          category: string;
          site_id: string | null;
          date: string;
          author_id: string | null;
          status: string;
          expiry_date: string | null;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          storage_path: string;
          notes: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          name: string;
          category: string;
          site_id?: string | null;
          date: string;
          author_id?: string | null;
          status?: string;
          expiry_date?: string | null;
          file_name: string;
          mime_type?: string;
          size_bytes?: number;
          storage_path?: string;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          name?: string;
          category?: string;
          site_id?: string | null;
          date?: string;
          author_id?: string | null;
          status?: string;
          expiry_date?: string | null;
          file_name?: string;
          mime_type?: string;
          size_bytes?: number;
          storage_path?: string;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "documents_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_author_id_same_org";
            columns: ["organization_id", "author_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "documents_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      employees: {
        Row: {
          id: string;
          organization_id: string;
          first_name: string;
          last_name: string;
          job_title: string;
          phone: string;
          email: string;
          site_id: string | null;
          status: string;
          hire_date: string | null;
          skills: string[];
          hourly_cost: number;
          notes: string;
          created_at: string;
          updated_at: string;
          availability: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          first_name: string;
          last_name: string;
          job_title?: string;
          phone?: string;
          email?: string;
          site_id?: string | null;
          status?: string;
          hire_date?: string | null;
          skills?: string[];
          hourly_cost?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          availability?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          first_name?: string;
          last_name?: string;
          job_title?: string;
          phone?: string;
          email?: string;
          site_id?: string | null;
          status?: string;
          hire_date?: string | null;
          skills?: string[];
          hourly_cost?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          availability?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "employees_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "employees_site_fk";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "employees_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      equipment: {
        Row: {
          id: string;
          organization_id: string;
          code: string;
          name: string;
          category: string;
          status: string;
          site_id: string | null;
          responsible_id: string | null;
          purchase_date: string | null;
          next_maintenance: string | null;
          daily_cost: number;
          notes: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          code: string;
          name: string;
          category: string;
          status?: string;
          site_id?: string | null;
          responsible_id?: string | null;
          purchase_date?: string | null;
          next_maintenance?: string | null;
          daily_cost?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          code?: string;
          name?: string;
          category?: string;
          status?: string;
          site_id?: string | null;
          responsible_id?: string | null;
          purchase_date?: string | null;
          next_maintenance?: string | null;
          daily_cost?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "equipment_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_responsible_id_fkey";
            columns: ["responsible_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_responsible_id_same_org";
            columns: ["organization_id", "responsible_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "equipment_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      equipment_assignments: {
        Row: {
          id: string;
          organization_id: string;
          equipment_id: string;
          site_id: string | null;
          responsible_id: string | null;
          start_date: string;
          end_date: string | null;
          note: string;
          created_by: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          equipment_id: string;
          site_id?: string | null;
          responsible_id?: string | null;
          start_date: string;
          end_date?: string | null;
          note?: string;
          created_by?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          equipment_id?: string;
          site_id?: string | null;
          responsible_id?: string | null;
          start_date?: string;
          end_date?: string | null;
          note?: string;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "equipment_assignments_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_assignments_created_by_same_org";
            columns: ["organization_id", "created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "equipment_assignments_equipment_id_fkey";
            columns: ["equipment_id"];
            isOneToOne: false;
            referencedRelation: "equipment";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_assignments_equipment_id_same_org";
            columns: ["organization_id", "equipment_id"];
            isOneToOne: false;
            referencedRelation: "equipment";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "equipment_assignments_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_assignments_responsible_id_fkey";
            columns: ["responsible_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_assignments_responsible_id_same_org";
            columns: ["organization_id", "responsible_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "equipment_assignments_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "equipment_assignments_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      expenses: {
        Row: {
          id: string;
          organization_id: string;
          site_id: string;
          category: string;
          nature: string;
          description: string;
          amount: number;
          date: string;
          supplier_id: string | null;
          document_ref: string;
          created_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          site_id: string;
          category: string;
          nature: string;
          description: string;
          amount: number;
          date: string;
          supplier_id?: string | null;
          document_ref?: string;
          created_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          site_id?: string;
          category?: string;
          nature?: string;
          description?: string;
          amount?: number;
          date?: string;
          supplier_id?: string | null;
          document_ref?: string;
          created_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "expenses_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "expenses_created_by_same_org";
            columns: ["organization_id", "created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "expenses_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "expenses_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "expenses_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "expenses_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "expenses_supplier_id_same_org";
            columns: ["organization_id", "supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      material_request_deliveries: {
        Row: {
          id: string;
          request_id: string;
          organization_id: string;
          delivered_at: string;
          warehouse_id: string;
          user_id: string | null;
          note: string;
        };
        Insert: {
          id?: string;
          request_id: string;
          organization_id: string;
          delivered_at?: string;
          warehouse_id: string;
          user_id?: string | null;
          note?: string;
        };
        Update: {
          id?: string;
          request_id?: string;
          organization_id?: string;
          delivered_at?: string;
          warehouse_id?: string;
          user_id?: string | null;
          note?: string;
        };
        Relationships: [
          {
            foreignKeyName: "material_request_deliveries_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_deliveries_request_id_fkey";
            columns: ["request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_deliveries_request_id_same_org";
            columns: ["organization_id", "request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_deliveries_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_deliveries_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_deliveries_warehouse_id_fkey";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_deliveries_warehouse_id_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      material_request_delivery_lines: {
        Row: {
          delivery_id: string;
          item_id: string;
          organization_id: string;
          quantity: number;
          movement_id: string;
        };
        Insert: {
          delivery_id: string;
          item_id: string;
          organization_id: string;
          quantity: number;
          movement_id: string;
        };
        Update: {
          delivery_id?: string;
          item_id?: string;
          organization_id?: string;
          quantity?: number;
          movement_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "material_request_delivery_lines_delivery_id_fkey";
            columns: ["delivery_id"];
            isOneToOne: false;
            referencedRelation: "material_request_deliveries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_delivery_id_same_org";
            columns: ["organization_id", "delivery_id"];
            isOneToOne: false;
            referencedRelation: "material_request_deliveries";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "material_request_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_item_id_same_org";
            columns: ["organization_id", "item_id"];
            isOneToOne: false;
            referencedRelation: "material_request_items";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_movement_id_fkey";
            columns: ["movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_movement_id_same_org";
            columns: ["organization_id", "movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_delivery_lines_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      material_request_items: {
        Row: {
          id: string;
          request_id: string;
          organization_id: string;
          product_id: string;
          quantity_requested: number;
          quantity_approved: number | null;
          quantity_delivered: number;
          note: string;
        };
        Insert: {
          id?: string;
          request_id: string;
          organization_id: string;
          product_id: string;
          quantity_requested: number;
          quantity_approved?: number | null;
          quantity_delivered?: number;
          note?: string;
        };
        Update: {
          id?: string;
          request_id?: string;
          organization_id?: string;
          product_id?: string;
          quantity_requested?: number;
          quantity_approved?: number | null;
          quantity_delivered?: number;
          note?: string;
        };
        Relationships: [
          {
            foreignKeyName: "material_request_items_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_items_product_id_same_org";
            columns: ["organization_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_request_items_request_id_fkey";
            columns: ["request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_request_items_request_id_same_org";
            columns: ["organization_id", "request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      material_requests: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          site_id: string;
          requester_id: string | null;
          request_date: string;
          needed_by: string;
          priority: string;
          status: string;
          notes: string;
          rejection_reason: string;
          purchase_order_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          site_id: string;
          requester_id?: string | null;
          request_date?: string;
          needed_by: string;
          priority?: string;
          status?: string;
          notes?: string;
          rejection_reason?: string;
          purchase_order_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          site_id?: string;
          requester_id?: string | null;
          request_date?: string;
          needed_by?: string;
          priority?: string;
          status?: string;
          notes?: string;
          rejection_reason?: string;
          purchase_order_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "material_requests_order_fk";
            columns: ["purchase_order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_requests_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_requests_purchase_order_id_same_org";
            columns: ["organization_id", "purchase_order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_requests_requester_id_fkey";
            columns: ["requester_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_requests_requester_id_same_org";
            columns: ["organization_id", "requester_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "material_requests_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "material_requests_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      notification_reads: {
        Row: {
          notification_id: string;
          profile_id: string;
          read_at: string;
        };
        Insert: {
          notification_id: string;
          profile_id: string;
          read_at?: string;
        };
        Update: {
          notification_id?: string;
          profile_id?: string;
          read_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notification_reads_notification_id_fkey";
            columns: ["notification_id"];
            isOneToOne: false;
            referencedRelation: "notifications";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notification_reads_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          id: string;
          organization_id: string;
          type: string;
          title: string;
          message: string;
          href: string;
          audience: string[];
          site_id: string | null;
          dedupe_key: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          type: string;
          title: string;
          message?: string;
          href?: string;
          audience: string[];
          site_id?: string | null;
          dedupe_key?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          type?: string;
          title?: string;
          message?: string;
          href?: string;
          audience?: string[];
          site_id?: string | null;
          dedupe_key?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      organizations: {
        Row: {
          id: string;
          name: string;
          vat_number: string;
          address: string;
          city: string;
          phone: string;
          email: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          vat_number?: string;
          address?: string;
          city?: string;
          phone?: string;
          email?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          vat_number?: string;
          address?: string;
          city?: string;
          phone?: string;
          email?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      photos: {
        Row: {
          id: string;
          organization_id: string;
          site_id: string;
          report_id: string | null;
          issue_id: string | null;
          caption: string;
          file_name: string;
          storage_path: string;
          size_bytes: number;
          width: number | null;
          height: number | null;
          uploaded_by: string | null;
          taken_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          site_id: string;
          report_id?: string | null;
          issue_id?: string | null;
          caption?: string;
          file_name: string;
          storage_path?: string;
          size_bytes?: number;
          width?: number | null;
          height?: number | null;
          uploaded_by?: string | null;
          taken_at?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          site_id?: string;
          report_id?: string | null;
          issue_id?: string | null;
          caption?: string;
          file_name?: string;
          storage_path?: string;
          size_bytes?: number;
          width?: number | null;
          height?: number | null;
          uploaded_by?: string | null;
          taken_at?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "photos_issue_id_fkey";
            columns: ["issue_id"];
            isOneToOne: false;
            referencedRelation: "site_issues";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "photos_issue_id_same_org";
            columns: ["organization_id", "issue_id"];
            isOneToOne: false;
            referencedRelation: "site_issues";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "photos_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "photos_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "photos_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "photos_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "photos_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "photos_uploaded_by_fkey";
            columns: ["uploaded_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "photos_uploaded_by_same_org";
            columns: ["organization_id", "uploaded_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      procurement_events: {
        Row: {
          id: string;
          organization_id: string;
          request_id: string | null;
          order_id: string | null;
          at: string;
          user_id: string | null;
          label: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          request_id?: string | null;
          order_id?: string | null;
          at?: string;
          user_id?: string | null;
          label: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          request_id?: string | null;
          order_id?: string | null;
          at?: string;
          user_id?: string | null;
          label?: string;
        };
        Relationships: [
          {
            foreignKeyName: "procurement_events_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "procurement_events_order_id_same_org";
            columns: ["organization_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "procurement_events_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "procurement_events_request_id_fkey";
            columns: ["request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "procurement_events_request_id_same_org";
            columns: ["organization_id", "request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "procurement_events_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "procurement_events_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      product_categories: {
        Row: {
          id: string;
          organization_id: string;
          parent_id: string | null;
          name: string;
          active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          parent_id?: string | null;
          name: string;
          active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          parent_id?: string | null;
          name?: string;
          active?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_categories_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_categories_parent_same_org";
            columns: ["organization_id", "parent_id"];
            isOneToOne: false;
            referencedRelation: "product_categories";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      product_locations: {
        Row: {
          id: string;
          organization_id: string;
          product_id: string;
          warehouse_id: string;
          location_id: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          product_id: string;
          warehouse_id: string;
          location_id: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          product_id?: string;
          warehouse_id?: string;
          location_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_locations_location_same_warehouse";
            columns: ["organization_id", "warehouse_id", "location_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_locations";
            referencedColumns: ["organization_id", "warehouse_id", "id"];
          },
          {
            foreignKeyName: "product_locations_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_locations_product_id_same_org";
            columns: ["organization_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      products: {
        Row: {
          id: string;
          organization_id: string;
          sku: string;
          name: string;
          category: string;
          description: string;
          unit: string;
          min_stock: number;
          unit_cost: number;
          supplier_id: string | null;
          location: string;
          active: boolean;
          created_at: string;
          updated_at: string;
          category_id: string | null;
          subcategory_id: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          sku: string;
          name: string;
          category?: string;
          description?: string;
          unit: string;
          min_stock?: number;
          unit_cost?: number;
          supplier_id?: string | null;
          location?: string;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
          category_id?: string | null;
          subcategory_id?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          sku?: string;
          name?: string;
          category?: string;
          description?: string;
          unit?: string;
          min_stock?: number;
          unit_cost?: number;
          supplier_id?: string | null;
          location?: string;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
          category_id?: string | null;
          subcategory_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "products_category_same_org";
            columns: ["organization_id", "category_id"];
            isOneToOne: false;
            referencedRelation: "product_categories";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "products_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_subcategory_same_org";
            columns: ["organization_id", "subcategory_id"];
            isOneToOne: false;
            referencedRelation: "product_categories";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_supplier_id_same_org";
            columns: ["organization_id", "supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      profiles: {
        Row: {
          id: string;
          user_id: string | null;
          organization_id: string;
          full_name: string;
          email: string;
          role: string;
          employee_id: string | null;
          title: string;
          active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          organization_id: string;
          full_name: string;
          email?: string;
          role: string;
          employee_id?: string | null;
          title?: string;
          active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          organization_id?: string;
          full_name?: string;
          email?: string;
          role?: string;
          employee_id?: string | null;
          title?: string;
          active?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "profiles_employee_id_fkey";
            columns: ["employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "profiles_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "profiles_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      purchase_order_deliveries: {
        Row: {
          id: string;
          order_id: string;
          organization_id: string;
          delivered_at: string;
          ddt_number: string;
          warehouse_id: string;
          user_id: string | null;
          note: string;
        };
        Insert: {
          id?: string;
          order_id: string;
          organization_id: string;
          delivered_at?: string;
          ddt_number?: string;
          warehouse_id: string;
          user_id?: string | null;
          note?: string;
        };
        Update: {
          id?: string;
          order_id?: string;
          organization_id?: string;
          delivered_at?: string;
          ddt_number?: string;
          warehouse_id?: string;
          user_id?: string | null;
          note?: string;
        };
        Relationships: [
          {
            foreignKeyName: "purchase_order_deliveries_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_order_id_same_org";
            columns: ["organization_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_warehouse_id_fkey";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_deliveries_warehouse_id_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      purchase_order_delivery_lines: {
        Row: {
          delivery_id: string;
          item_id: string;
          organization_id: string;
          quantity: number;
          movement_id: string;
        };
        Insert: {
          delivery_id: string;
          item_id: string;
          organization_id: string;
          quantity: number;
          movement_id: string;
        };
        Update: {
          delivery_id?: string;
          item_id?: string;
          organization_id?: string;
          quantity?: number;
          movement_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "purchase_order_delivery_lines_delivery_id_fkey";
            columns: ["delivery_id"];
            isOneToOne: false;
            referencedRelation: "purchase_order_deliveries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_delivery_id_same_org";
            columns: ["organization_id", "delivery_id"];
            isOneToOne: false;
            referencedRelation: "purchase_order_deliveries";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "purchase_order_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_item_id_same_org";
            columns: ["organization_id", "item_id"];
            isOneToOne: false;
            referencedRelation: "purchase_order_items";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_movement_id_fkey";
            columns: ["movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_movement_id_same_org";
            columns: ["organization_id", "movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_delivery_lines_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      purchase_order_items: {
        Row: {
          id: string;
          order_id: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          unit_price: number;
          quantity_received: number;
        };
        Insert: {
          id?: string;
          order_id: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          unit_price: number;
          quantity_received?: number;
        };
        Update: {
          id?: string;
          order_id?: string;
          organization_id?: string;
          product_id?: string;
          quantity?: number;
          unit_price?: number;
          quantity_received?: number;
        };
        Relationships: [
          {
            foreignKeyName: "purchase_order_items_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_items_order_id_same_org";
            columns: ["organization_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "purchase_orders";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_order_items_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_order_items_product_id_same_org";
            columns: ["organization_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      purchase_orders: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          supplier_id: string;
          site_id: string | null;
          request_id: string | null;
          order_date: string;
          expected_date: string;
          status: string;
          notes: string;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          supplier_id: string;
          site_id?: string | null;
          request_id?: string | null;
          order_date?: string;
          expected_date: string;
          status?: string;
          notes?: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          supplier_id?: string;
          site_id?: string | null;
          request_id?: string | null;
          order_date?: string;
          expected_date?: string;
          status?: string;
          notes?: string;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "purchase_orders_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_orders_created_by_same_org";
            columns: ["organization_id", "created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_orders_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_orders_request_id_fkey";
            columns: ["request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_orders_request_id_same_org";
            columns: ["organization_id", "request_id"];
            isOneToOne: false;
            referencedRelation: "material_requests";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_orders_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_orders_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "purchase_orders_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "purchase_orders_supplier_id_same_org";
            columns: ["organization_id", "supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      report_return_regularizations: {
        Row: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          line_id: string;
          movement_id: string;
          from_warehouse_id: string;
          to_warehouse_id: string;
          quantity: number;
          reason: string;
          profile_id: string | null;
          created_at: string;
        };
        Insert: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          line_id: string;
          movement_id: string;
          from_warehouse_id: string;
          to_warehouse_id: string;
          quantity: number;
          reason: string;
          profile_id?: string | null;
          created_at?: string;
        };
        Update: {
          organization_id?: string;
          operation_key?: string;
          report_id?: string;
          line_id?: string;
          movement_id?: string;
          from_warehouse_id?: string;
          to_warehouse_id?: string;
          quantity?: number;
          reason?: string;
          profile_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "report_return_regularizations_from_same_org";
            columns: ["organization_id", "from_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "report_return_regularizations_movement_same_org";
            columns: ["organization_id", "movement_id"];
            isOneToOne: false;
            referencedRelation: "stock_movements";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "report_return_regularizations_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_return_regularizations_report_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "report_return_regularizations_to_same_org";
            columns: ["organization_id", "to_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      report_save_requests: {
        Row: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          content_hash: string;
          profile_id: string;
          result: Json;
          created_at: string;
        };
        Insert: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          content_hash: string;
          profile_id: string;
          result: Json;
          created_at?: string;
        };
        Update: {
          organization_id?: string;
          operation_key?: string;
          report_id?: string;
          content_hash?: string;
          profile_id?: string;
          result?: Json;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "report_save_requests_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_save_requests_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_save_requests_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
        ];
      };
      report_submissions: {
        Row: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          movements: number;
          submitted_by: string | null;
          created_at: string;
        };
        Insert: {
          organization_id: string;
          operation_key: string;
          report_id: string;
          movements?: number;
          submitted_by?: string | null;
          created_at?: string;
        };
        Update: {
          organization_id?: string;
          operation_key?: string;
          report_id?: string;
          movements?: number;
          submitted_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "report_submissions_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_submissions_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_submissions_submitted_by_fkey";
            columns: ["submitted_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      site_assignments: {
        Row: {
          id: string;
          organization_id: string;
          employee_id: string;
          site_id: string | null;
          start_date: string;
          end_date: string | null;
          note: string;
          created_by: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          employee_id: string;
          site_id?: string | null;
          start_date: string;
          end_date?: string | null;
          note?: string;
          created_by?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          employee_id?: string;
          site_id?: string | null;
          start_date?: string;
          end_date?: string | null;
          note?: string;
          created_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "site_assignments_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_assignments_created_by_same_org";
            columns: ["organization_id", "created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "site_assignments_employee_id_fkey";
            columns: ["employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_assignments_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "site_assignments_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_assignments_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_assignments_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      site_issues: {
        Row: {
          id: string;
          organization_id: string;
          site_id: string;
          title: string;
          description: string;
          severity: string;
          status: string;
          reported_by: string | null;
          report_id: string | null;
          created_at: string;
          resolved_at: string | null;
          resolved_by: string | null;
          resolution_note: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          site_id: string;
          title: string;
          description?: string;
          severity: string;
          status?: string;
          reported_by?: string | null;
          report_id?: string | null;
          created_at?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          resolution_note?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          site_id?: string;
          title?: string;
          description?: string;
          severity?: string;
          status?: string;
          reported_by?: string | null;
          report_id?: string | null;
          created_at?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          resolution_note?: string;
        };
        Relationships: [
          {
            foreignKeyName: "site_issues_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_issues_report_fk";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_issues_report_id_same_org";
            columns: ["organization_id", "report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "site_issues_reported_by_fkey";
            columns: ["reported_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_issues_reported_by_same_org";
            columns: ["organization_id", "reported_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "site_issues_resolved_by_fkey";
            columns: ["resolved_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_issues_resolved_by_same_org";
            columns: ["organization_id", "resolved_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "site_issues_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_issues_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      sites: {
        Row: {
          id: string;
          organization_id: string;
          code: string;
          name: string;
          client: string;
          address: string;
          city: string;
          description: string;
          start_date: string;
          expected_end_date: string;
          budget: number;
          contract_value: number | null;
          foreman_id: string | null;
          status: string;
          progress: number;
          notes: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          code: string;
          name: string;
          client: string;
          address: string;
          city: string;
          description?: string;
          start_date: string;
          expected_end_date: string;
          budget?: number;
          contract_value?: number | null;
          foreman_id?: string | null;
          status?: string;
          progress?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          code?: string;
          name?: string;
          client?: string;
          address?: string;
          city?: string;
          description?: string;
          start_date?: string;
          expected_end_date?: string;
          budget?: number;
          contract_value?: number | null;
          foreman_id?: string | null;
          status?: string;
          progress?: number;
          notes?: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "sites_foreman_id_fkey";
            columns: ["foreman_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sites_foreman_id_same_org";
            columns: ["organization_id", "foreman_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "sites_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      stock_counts: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          warehouse_id: string;
          employee_id: string | null;
          user_id: string | null;
          count_key: string;
          lines: Json;
          occurred_at: string;
          client_recorded_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          warehouse_id: string;
          employee_id?: string | null;
          user_id?: string | null;
          count_key: string;
          lines: Json;
          occurred_at?: string;
          client_recorded_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          warehouse_id?: string;
          employee_id?: string | null;
          user_id?: string | null;
          count_key?: string;
          lines?: Json;
          occurred_at?: string;
          client_recorded_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "stock_counts_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_counts_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_counts_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_counts_warehouse_id_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      stock_movements: {
        Row: {
          id: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          type: string;
          occurred_at: string;
          user_id: string | null;
          from_warehouse_id: string | null;
          to_warehouse_id: string | null;
          site_id: string | null;
          supplier_id: string | null;
          reason: string;
          document_ref: string;
          unit_cost: number;
          source_type: string;
          source_id: string | null;
          operation_key: string;
          created_at: string;
          operation_id: string | null;
          employee_id: string | null;
          client_recorded_at: string | null;
          seq: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          product_id: string;
          quantity: number;
          type: string;
          occurred_at?: string;
          user_id?: string | null;
          from_warehouse_id?: string | null;
          to_warehouse_id?: string | null;
          site_id?: string | null;
          supplier_id?: string | null;
          reason?: string;
          document_ref?: string;
          unit_cost?: number;
          source_type: string;
          source_id?: string | null;
          operation_key: string;
          created_at?: string;
          operation_id?: string | null;
          employee_id?: string | null;
          client_recorded_at?: string | null;
          seq?: number;
        };
        Update: {
          id?: string;
          organization_id?: string;
          product_id?: string;
          quantity?: number;
          type?: string;
          occurred_at?: string;
          user_id?: string | null;
          from_warehouse_id?: string | null;
          to_warehouse_id?: string | null;
          site_id?: string | null;
          supplier_id?: string | null;
          reason?: string;
          document_ref?: string;
          unit_cost?: number;
          source_type?: string;
          source_id?: string | null;
          operation_key?: string;
          created_at?: string;
          operation_id?: string | null;
          employee_id?: string | null;
          client_recorded_at?: string | null;
          seq?: number;
        };
        Relationships: [
          {
            foreignKeyName: "stock_movements_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_from_warehouse_id_fkey";
            columns: ["from_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_from_warehouse_id_same_org";
            columns: ["organization_id", "from_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_operation_id_same_org";
            columns: ["organization_id", "operation_id"];
            isOneToOne: false;
            referencedRelation: "stock_operations";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_product_id_same_org";
            columns: ["organization_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_supplier_id_same_org";
            columns: ["organization_id", "supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_to_warehouse_id_fkey";
            columns: ["to_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_to_warehouse_id_same_org";
            columns: ["organization_id", "to_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_movements_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_movements_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      stock_operations: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          kind: string;
          from_warehouse_id: string | null;
          to_warehouse_id: string | null;
          site_id: string | null;
          supplier_id: string | null;
          employee_id: string | null;
          plate_snapshot: string | null;
          note: string;
          reason: string;
          document_ref: string;
          user_id: string | null;
          operation_key: string;
          occurred_at: string;
          client_recorded_at: string | null;
          created_at: string;
          count_id: string | null;
          adjustment_reason: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          kind: string;
          from_warehouse_id?: string | null;
          to_warehouse_id?: string | null;
          site_id?: string | null;
          supplier_id?: string | null;
          employee_id?: string | null;
          plate_snapshot?: string | null;
          note?: string;
          reason?: string;
          document_ref?: string;
          user_id?: string | null;
          operation_key: string;
          occurred_at?: string;
          client_recorded_at?: string | null;
          created_at?: string;
          count_id?: string | null;
          adjustment_reason?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          kind?: string;
          from_warehouse_id?: string | null;
          to_warehouse_id?: string | null;
          site_id?: string | null;
          supplier_id?: string | null;
          employee_id?: string | null;
          plate_snapshot?: string | null;
          note?: string;
          reason?: string;
          document_ref?: string;
          user_id?: string | null;
          operation_key?: string;
          occurred_at?: string;
          client_recorded_at?: string | null;
          created_at?: string;
          count_id?: string | null;
          adjustment_reason?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "stock_operations_count_id_same_org";
            columns: ["organization_id", "count_id"];
            isOneToOne: false;
            referencedRelation: "stock_counts";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_employee_id_same_org";
            columns: ["organization_id", "employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_from_warehouse_id_same_org";
            columns: ["organization_id", "from_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stock_operations_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_supplier_id_same_org";
            columns: ["organization_id", "supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_to_warehouse_id_same_org";
            columns: ["organization_id", "to_warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "stock_operations_user_id_same_org";
            columns: ["organization_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      suppliers: {
        Row: {
          id: string;
          organization_id: string;
          name: string;
          contact_name: string;
          phone: string;
          email: string;
          address: string;
          city: string;
          vat_number: string;
          categories: string[];
          notes: string;
          active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          name: string;
          contact_name?: string;
          phone?: string;
          email?: string;
          address?: string;
          city?: string;
          vat_number?: string;
          categories?: string[];
          notes?: string;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          name?: string;
          contact_name?: string;
          phone?: string;
          email?: string;
          address?: string;
          city?: string;
          vat_number?: string;
          categories?: string[];
          notes?: string;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "suppliers_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      warehouse_locations: {
        Row: {
          id: string;
          organization_id: string;
          warehouse_id: string;
          parent_id: string | null;
          name: string;
          active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          warehouse_id: string;
          parent_id?: string | null;
          name: string;
          active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          warehouse_id?: string;
          parent_id?: string | null;
          name?: string;
          active?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "warehouse_locations_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_locations_parent_same_warehouse";
            columns: ["organization_id", "warehouse_id", "parent_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_locations";
            referencedColumns: ["organization_id", "warehouse_id", "id"];
          },
          {
            foreignKeyName: "warehouse_locations_warehouse_id_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      warehouse_renames: {
        Row: {
          id: string;
          organization_id: string;
          warehouse_id: string;
          old_name: string;
          old_address: string;
          new_name: string;
          new_address: string;
          changed_at: string;
          profile_id: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          warehouse_id: string;
          old_name: string;
          old_address: string;
          new_name: string;
          new_address: string;
          changed_at?: string;
          profile_id?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          warehouse_id?: string;
          old_name?: string;
          old_address?: string;
          new_name?: string;
          new_address?: string;
          changed_at?: string;
          profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "warehouse_renames_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_renames_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_renames_warehouse_same_org";
            columns: ["organization_id", "warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      warehouses: {
        Row: {
          id: string;
          organization_id: string;
          name: string;
          code: string;
          address: string;
          is_main: boolean;
          kind: string;
          active: boolean;
          closed_at: string | null;
          created_at: string;
          responsible_employee_id: string | null;
          plate: string | null;
          site_id: string | null;
          equipment_id: string | null;
        };
        Insert: {
          id?: string;
          organization_id: string;
          name: string;
          code: string;
          address?: string;
          is_main?: boolean;
          kind?: string;
          active?: boolean;
          closed_at?: string | null;
          created_at?: string;
          responsible_employee_id?: string | null;
          plate?: string | null;
          site_id?: string | null;
          equipment_id?: string | null;
        };
        Update: {
          id?: string;
          organization_id?: string;
          name?: string;
          code?: string;
          address?: string;
          is_main?: boolean;
          kind?: string;
          active?: boolean;
          closed_at?: string | null;
          created_at?: string;
          responsible_employee_id?: string | null;
          plate?: string | null;
          site_id?: string | null;
          equipment_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "warehouses_equipment_id_same_org";
            columns: ["organization_id", "equipment_id"];
            isOneToOne: false;
            referencedRelation: "equipment";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "warehouses_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouses_responsible_employee_id_same_org";
            columns: ["organization_id", "responsible_employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["organization_id", "id"];
          },
          {
            foreignKeyName: "warehouses_site_id_same_org";
            columns: ["organization_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["organization_id", "id"];
          },
        ];
      };
      work_entries: {
        Row: {
          id: string;
          organization_id: string;
          number: string;
          site_id: string;
          activity_id: string;
          employee_id: string;
          author_id: string;
          date: string;
          description: string;
          hours: number;
          progress_before: number;
          progress_after: number;
          warehouse_id: string | null;
          materials: Json;
          photo_ids: string[];
          notes: string;
          status: string;
          correction_reason: string;
          reviewed_at: string | null;
          reviewed_by: string | null;
          report_id: string | null;
          operation_key: string;
          content_hash: string;
          event_seq: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          number: string;
          site_id: string;
          activity_id: string;
          employee_id: string;
          author_id: string;
          date?: string;
          description: string;
          hours: number;
          progress_before: number;
          progress_after: number;
          warehouse_id?: string | null;
          materials?: Json;
          photo_ids?: string[];
          notes?: string;
          status?: string;
          correction_reason?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          report_id?: string | null;
          operation_key: string;
          content_hash: string;
          event_seq?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          number?: string;
          site_id?: string;
          activity_id?: string;
          employee_id?: string;
          author_id?: string;
          date?: string;
          description?: string;
          hours?: number;
          progress_before?: number;
          progress_after?: number;
          warehouse_id?: string | null;
          materials?: Json;
          photo_ids?: string[];
          notes?: string;
          status?: string;
          correction_reason?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          report_id?: string | null;
          operation_key?: string;
          content_hash?: string;
          event_seq?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "work_entries_activity_id_fkey";
            columns: ["activity_id"];
            isOneToOne: false;
            referencedRelation: "activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_employee_id_fkey";
            columns: ["employee_id"];
            isOneToOne: false;
            referencedRelation: "employees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_reviewed_by_fkey";
            columns: ["reviewed_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_site_id_fkey";
            columns: ["site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entries_warehouse_id_fkey";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["id"];
          },
        ];
      };
      work_entry_events: {
        Row: {
          id: string;
          organization_id: string;
          work_entry_id: string;
          seq: number;
          at: string;
          profile_id: string;
          action: string;
          note: string;
          before: Json | null;
          after: Json | null;
          report_id: string | null;
          event_key: string;
          content_hash: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          work_entry_id: string;
          seq: number;
          at?: string;
          profile_id: string;
          action: string;
          note?: string;
          before?: Json | null;
          after?: Json | null;
          report_id?: string | null;
          event_key: string;
          content_hash: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          work_entry_id?: string;
          seq?: number;
          at?: string;
          profile_id?: string;
          action?: string;
          note?: string;
          before?: Json | null;
          after?: Json | null;
          report_id?: string | null;
          event_key?: string;
          content_hash?: string;
        };
        Relationships: [
          {
            foreignKeyName: "work_entry_events_organization_id_fkey";
            columns: ["organization_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entry_events_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entry_events_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "daily_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_entry_events_work_entry_id_fkey";
            columns: ["work_entry_id"];
            isOneToOne: false;
            referencedRelation: "work_entries";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      assign_and_consume: {
        Args: { p: Json };
        Returns: Json;
      };
      close_warehouse: {
        Args: { p_warehouse: string };
        Returns: boolean;
      };
      create_location: {
        Args: { p_warehouse: string; p_parent: string; p_name: string };
        Returns: string;
      };
      create_product_category: {
        Args: { p_parent: string; p_name: string };
        Returns: string;
      };
      create_warehouse: {
        Args: { p_warehouse: Json };
        Returns: string;
      };
      deliver_material_request: {
        Args: { p_request: string; p_warehouse: string; p_lines: Json; p_note: string; p_operation_key: string };
        Returns: number;
      };
      employee_costs: {
        Args: Record<PropertyKey, never>;
        Returns: { employee_id: string; hourly_cost: number }[];
      };
      employee_private: {
        Args: Record<PropertyKey, never>;
        Returns: { employee_id: string; status: string; hire_date: string; notes: string }[];
      };
      equipment_costs: {
        Args: Record<PropertyKey, never>;
        Returns: { equipment_id: string; daily_cost: number }[];
      };
      import_initial_inventory: {
        Args: { p_payload: Json };
        Returns: Json;
      };
      movement_costs: {
        Args: { p_after_seq?: number };
        Returns: { movement_id: string; seq: number; unit_cost: number }[];
      };
      people_directory: {
        Args: Record<PropertyKey, never>;
        Returns: { profile_id: string; employee_id: string; display_name: string; role: string }[];
      };
      product_costs: {
        Args: Record<PropertyKey, never>;
        Returns: { product_id: string; unit_cost: number }[];
      };
      receive_purchase_order: {
        Args: { p_order: string; p_warehouse: string; p_ddt: string; p_lines: Json; p_note: string; p_operation_key: string };
        Returns: number;
      };
      register_stock_count: {
        Args: { p_count: Json };
        Returns: Json;
      };
      register_stock_movement: {
        Args: { p_movement: Json };
        Returns: string;
      };
      register_stock_operation: {
        Args: { p_operation: Json };
        Returns: Json;
      };
      register_work_entry: {
        Args: { p: Json };
        Returns: Json;
      };
      regularize_report_return: {
        Args: { p: Json };
        Returns: Json;
      };
      rename_location: {
        Args: { p_location: string; p_name: string };
        Returns: boolean;
      };
      rename_product_category: {
        Args: { p_category: string; p_name: string };
        Returns: boolean;
      };
      rename_warehouse: {
        Args: { p_warehouse: string; p_name: string; p_address: string };
        Returns: boolean;
      };
      reopen_daily_report: {
        Args: { p_report: string };
        Returns: undefined;
      };
      report_material_sources: {
        Args: { p_site: string; p_report?: string };
        Returns: { warehouse_id: string; warehouse_name: string; warehouse_kind: string; plate: string; responsible_employee_id: string; responsible_name: string; product_id: string; available: number }[];
      };
      review_daily_report: {
        Args: { p_report: string; p_decision: string; p_reason?: string };
        Returns: undefined;
      };
      review_work_entry: {
        Args: { p: Json };
        Returns: Json;
      };
      save_daily_report: {
        Args: { p: Json };
        Returns: Json;
      };
      save_daily_report_with_work: {
        Args: { p: Json; p_work_entry_ids: string[]; p_operation_key: string };
        Returns: Json;
      };
      set_location_active: {
        Args: { p_location: string; p_active: boolean };
        Returns: boolean;
      };
      set_product_category_active: {
        Args: { p_category: string; p_active: boolean };
        Returns: boolean;
      };
      set_product_location: {
        Args: { p_product: string; p_warehouse: string; p_location: string };
        Returns: undefined;
      };
      set_warehouse_responsible: {
        Args: { p_warehouse: string; p_employee: string };
        Returns: undefined;
      };
      site_financials: {
        Args: Record<PropertyKey, never>;
        Returns: { site_id: string; budget: number; contract_value: number }[];
      };
      stock_levels: {
        Args: Record<PropertyKey, never>;
        Returns: { product_id: string; warehouse_id: string; quantity: number }[];
      };
      submit_daily_report: {
        Args: { p_report: string };
        Returns: number;
      };
      submit_daily_report_once: {
        Args: { p_report: string; p_operation_key: string };
        Returns: Json;
      };
      update_activity_progress: {
        Args: { p_activity: string; p_status: string; p_progress: number; p_add_hours?: number };
        Returns: undefined;
      };
      update_site_status: {
        Args: { p_site: string; p_status: string; p_progress: number };
        Returns: undefined;
      };
      update_work_entry: {
        Args: { p: Json };
        Returns: Json;
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicSchema = Database["public"];
export type Tables<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Row"];
export type TablesInsert<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Update"];
export type RpcName = keyof PublicSchema["Functions"];
