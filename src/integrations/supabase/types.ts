export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      ai_processing_logs: {
        Row: {
          attempts: number
          company_id: string
          created_at: string
          created_by: string | null
          error: string | null
          extraction_result: Json | null
          id: string
          model: string
          processing_ms: number | null
          provider: string
          purchase_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          company_id: string
          created_at?: string
          created_by?: string | null
          error?: string | null
          extraction_result?: Json | null
          id?: string
          model: string
          processing_ms?: number | null
          provider: string
          purchase_id: string
          status: string
        }
        Update: {
          attempts?: number
          company_id?: string
          created_at?: string
          created_by?: string | null
          error?: string | null
          extraction_result?: Json | null
          id?: string
          model?: string
          processing_ms?: number | null
          provider?: string
          purchase_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_processing_logs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ai_processing_logs_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          company_id: string
          created_at: string
          entity_id: string | null
          entity_type: string | null
          id: string
          metadata: NonNullable<Json>
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          company_id: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          metadata?: NonNullable<Json>
          user_id?: string | null
        }
        Update: {
          action?: string
          company_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          metadata?: NonNullable<Json>
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          address: string | null
          business_name: string | null
          created_at: string
          financial_year: string | null
          gstin: string | null
          id: string
          name: string
          state: string | null
          state_code: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          business_name?: string | null
          created_at?: string
          financial_year?: string | null
          gstin?: string | null
          id?: string
          name: string
          state?: string | null
          state_code?: string | null
          updated_at?: string
        }
        Update: {
          address?: string | null
          business_name?: string | null
          created_at?: string
          financial_year?: string | null
          gstin?: string | null
          id?: string
          name?: string
          state?: string | null
          state_code?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      product_aliases: {
        Row: {
          alias_name: string
          company_id: string
          created_at: string
          id: string
          product_id: string
          supplier_id: string | null
        }
        ComputedFields: never
        Insert: {
          alias_name: string
          company_id: string
          created_at?: string
          id?: string
          product_id: string
          supplier_id?: string | null
        }
        Update: {
          alias_name?: string
          company_id?: string
          created_at?: string
          id?: string
          product_id?: string
          supplier_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_aliases_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_aliases_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_aliases_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          active: boolean
          barcode: string | null
          brand: string | null
          category: string | null
          company_id: string
          created_at: string
          current_stock: number
          gst_percent: number
          hsn: string | null
          id: string
          minimum_stock: number
          name: string
          purchase_rate: number
          selling_rate: number
          sku: string | null
          tally_stock_item_name: string | null
          unit: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          barcode?: string | null
          brand?: string | null
          category?: string | null
          company_id: string
          created_at?: string
          current_stock?: number
          gst_percent?: number
          hsn?: string | null
          id?: string
          minimum_stock?: number
          name: string
          purchase_rate?: number
          selling_rate?: number
          sku?: string | null
          tally_stock_item_name?: string | null
          unit?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          barcode?: string | null
          brand?: string | null
          category?: string | null
          company_id?: string
          created_at?: string
          current_stock?: number
          gst_percent?: number
          hsn?: string | null
          id?: string
          minimum_stock?: number
          name?: string
          purchase_rate?: number
          selling_rate?: number
          sku?: string | null
          tally_stock_item_name?: string | null
          unit?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          company_id: string | null
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id: string
          updated_at?: string
        }
        Update: {
          company_id?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_invoice_files: {
        Row: {
          company_id: string
          created_at: string
          file_name: string | null
          id: string
          mime_type: string
          page_count: number | null
          page_number: number
          purchase_id: string
          size_bytes: number
          storage_path: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          file_name?: string | null
          id?: string
          mime_type: string
          page_count?: number | null
          page_number: number
          purchase_id: string
          size_bytes?: number
          storage_path: string
        }
        Update: {
          company_id?: string
          created_at?: string
          file_name?: string | null
          id?: string
          mime_type?: string
          page_count?: number | null
          page_number?: number
          purchase_id?: string
          size_bytes?: number
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_invoice_files_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoice_files_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_invoices: {
        Row: {
          ai_processed_at: string | null
          cess: number
          cgst: number
          company_id: string
          confirmed_at: string | null
          confirmed_by: string | null
          created_at: string
          created_by: string | null
          discount: number
          due_date: string | null
          extraction: Json | null
          grand_total: number
          id: string
          igst: number
          invoice_date: string | null
          invoice_number: string | null
          round_off: number
          sgst: number
          source_image_url: string | null
          source_pdf_url: string | null
          status: string
          subtotal: number
          supplier_id: string | null
          synced_at: string | null
          tally_response: Json | null
          tally_status: string
          tally_supplier_gstin: string | null
          tally_supplier_ledger_name: string | null
          tally_voucher_number: string | null
          taxable_amount: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ai_processed_at?: string | null
          cess?: number
          cgst?: number
          company_id: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          created_by?: string | null
          discount?: number
          due_date?: string | null
          extraction?: Json | null
          grand_total?: number
          id?: string
          igst?: number
          invoice_date?: string | null
          invoice_number?: string | null
          round_off?: number
          sgst?: number
          source_image_url?: string | null
          source_pdf_url?: string | null
          status?: string
          subtotal?: number
          supplier_id?: string | null
          synced_at?: string | null
          tally_response?: Json | null
          tally_status?: string
          tally_supplier_gstin?: string | null
          tally_supplier_ledger_name?: string | null
          tally_voucher_number?: string | null
          taxable_amount?: number
          updated_at?: string
        }
        Update: {
          ai_processed_at?: string | null
          cess?: number
          cgst?: number
          company_id?: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          created_by?: string | null
          discount?: number
          due_date?: string | null
          extraction?: Json | null
          grand_total?: number
          id?: string
          igst?: number
          invoice_date?: string | null
          invoice_number?: string | null
          round_off?: number
          sgst?: number
          source_image_url?: string | null
          source_pdf_url?: string | null
          status?: string
          subtotal?: number
          supplier_id?: string | null
          synced_at?: string | null
          tally_response?: Json | null
          tally_status?: string
          tally_supplier_gstin?: string | null
          tally_supplier_ledger_name?: string | null
          tally_voucher_number?: string | null
          taxable_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_invoices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_items: {
        Row: {
          ai_confidence: number | null
          cess_amount: number
          cgst_amount: number
          created_at: string
          discount_amount: number
          discount_percent: number
          field_confidence: Json | null
          free_quantity: number
          gst_percent: number
          hsn: string | null
          id: string
          igst_amount: number
          line_number: number | null
          manually_verified: boolean
          match_method: string | null
          match_status: string | null
          product_id: string | null
          purchase_id: string
          quantity: number
          rate: number
          raw_product_name: string | null
          sgst_amount: number
          taxable_amount: number
          total_amount: number
          unit: string | null
          unit_extracted: string | null
        }
        ComputedFields: never
        Insert: {
          ai_confidence?: number | null
          cess_amount?: number
          cgst_amount?: number
          created_at?: string
          discount_amount?: number
          discount_percent?: number
          field_confidence?: Json | null
          free_quantity?: number
          gst_percent?: number
          hsn?: string | null
          id?: string
          igst_amount?: number
          line_number?: number | null
          manually_verified?: boolean
          match_method?: string | null
          match_status?: string | null
          product_id?: string | null
          purchase_id: string
          quantity?: number
          rate?: number
          raw_product_name?: string | null
          sgst_amount?: number
          taxable_amount?: number
          total_amount?: number
          unit?: string | null
          unit_extracted?: string | null
        }
        Update: {
          ai_confidence?: number | null
          cess_amount?: number
          cgst_amount?: number
          created_at?: string
          discount_amount?: number
          discount_percent?: number
          field_confidence?: Json | null
          free_quantity?: number
          gst_percent?: number
          hsn?: string | null
          id?: string
          igst_amount?: number
          line_number?: number | null
          manually_verified?: boolean
          match_method?: string | null
          match_status?: string | null
          product_id?: string | null
          purchase_id?: string
          quantity?: number
          rate?: number
          raw_product_name?: string | null
          sgst_amount?: number
          taxable_amount?: number
          total_amount?: number
          unit?: string | null
          unit_extracted?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_items_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          balance_after: number
          balance_before: number
          company_id: string
          created_at: string
          id: string
          movement_type: string
          product_id: string
          purchase_id: string | null
          quantity: number
        }
        ComputedFields: never
        Insert: {
          balance_after?: number
          balance_before?: number
          company_id: string
          created_at?: string
          id?: string
          movement_type: string
          product_id: string
          purchase_id?: string | null
          quantity: number
        }
        Update: {
          balance_after?: number
          balance_before?: number
          company_id?: string
          created_at?: string
          id?: string
          movement_type?: string
          product_id?: string
          purchase_id?: string | null
          quantity?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          active: boolean
          address: string | null
          company_id: string
          created_at: string
          email: string | null
          gstin: string | null
          id: string
          name: string
          payment_terms: string | null
          phone: string | null
          state: string | null
          state_code: string | null
          tally_ledger_name: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          address?: string | null
          company_id: string
          created_at?: string
          email?: string | null
          gstin?: string | null
          id?: string
          name: string
          payment_terms?: string | null
          phone?: string | null
          state?: string | null
          state_code?: string | null
          tally_ledger_name?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          address?: string | null
          company_id?: string
          created_at?: string
          email?: string | null
          gstin?: string | null
          id?: string
          name?: string
          payment_terms?: string | null
          phone?: string | null
          state?: string | null
          state_code?: string | null
          tally_ledger_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_bridges: {
        Row: {
          bridge_version: string | null
          company_id: string
          computer_name: string | null
          created_at: string
          created_by: string | null
          id: string
          last_error: string | null
          last_heartbeat_at: string | null
          name: string
          revoked_at: string | null
          status: string
          tally_company: string | null
          tally_running: boolean
          tally_version: string | null
          token_hash: string
          token_prefix: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bridge_version?: string | null
          company_id: string
          computer_name?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          last_error?: string | null
          last_heartbeat_at?: string | null
          name: string
          revoked_at?: string | null
          status?: string
          tally_company?: string | null
          tally_running?: boolean
          tally_version?: string | null
          token_hash: string
          token_prefix: string
          updated_at?: string
        }
        Update: {
          bridge_version?: string | null
          company_id?: string
          computer_name?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          last_error?: string | null
          last_heartbeat_at?: string | null
          name?: string
          revoked_at?: string | null
          status?: string
          tally_company?: string | null
          tally_running?: boolean
          tally_version?: string | null
          token_hash?: string
          token_prefix?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_bridges_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_default_ledger_mappings: {
        Row: {
          company_id: string
          created_at: string
          default_ledger_name: string
          tally_ledger_name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          default_ledger_name: string
          tally_ledger_name: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          default_ledger_name?: string
          tally_ledger_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_default_ledger_mappings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_godowns: {
        Row: {
          alter_id: number | null
          company_id: string
          created_at: string
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          name: string
          parent_group: string | null
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          company_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          company_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name?: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_godowns_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_ledger_groups: {
        Row: {
          alter_id: number | null
          company_id: string
          created_at: string
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          name: string
          parent_group: string | null
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          company_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          company_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name?: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_ledger_groups_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_ledgers: {
        Row: {
          alter_id: number | null
          company_id: string
          created_at: string
          gstin: string | null
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          name: string
          parent_group: string | null
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          company_id: string
          created_at?: string
          gstin?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          company_id?: string
          created_at?: string
          gstin?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name?: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_ledgers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_master_action_queue: {
        Row: {
          action: NonNullable<Json>
          attempts: number
          bridge_id: string | null
          claimed_at: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          id: string
          last_error: string | null
          master_key: string
          master_name: string
          master_type: string
          purchase_id: string
          requested_by: string
          result: Json | null
          source_company: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          action: NonNullable<Json>
          attempts?: number
          bridge_id?: string | null
          claimed_at?: string | null
          company_id: string
          completed_at?: string | null
          created_at?: string
          id?: string
          last_error?: string | null
          master_key: string
          master_name: string
          master_type: string
          purchase_id: string
          requested_by: string
          result?: Json | null
          source_company?: string | null
          status?: string
        }
        Update: {
          action?: NonNullable<Json>
          attempts?: number
          bridge_id?: string | null
          claimed_at?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          last_error?: string | null
          master_key?: string
          master_name?: string
          master_type?: string
          purchase_id?: string
          requested_by?: string
          result?: Json | null
          source_company?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_master_action_queue_bridge_id_fkey"
            columns: ["bridge_id"]
            isOneToOne: false
            referencedRelation: "tally_bridges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_master_action_queue_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_master_action_queue_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_master_action_queue_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_master_sync_runs: {
        Row: {
          bridge_id: string | null
          company_id: string
          completed_at: string | null
          counts: NonNullable<Json>
          created_at: string
          error_message: string | null
          id: string
          max_alter_id: number | null
          requested_by: string | null
          since_alter_id: number
          source_company: string | null
          started_at: string | null
          status: string
          sync_mode: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bridge_id?: string | null
          company_id: string
          completed_at?: string | null
          counts?: NonNullable<Json>
          created_at?: string
          error_message?: string | null
          id?: string
          max_alter_id?: number | null
          requested_by?: string | null
          since_alter_id?: number
          source_company?: string | null
          started_at?: string | null
          status?: string
          sync_mode?: string
          updated_at?: string
        }
        Update: {
          bridge_id?: string | null
          company_id?: string
          completed_at?: string | null
          counts?: NonNullable<Json>
          created_at?: string
          error_message?: string | null
          id?: string
          max_alter_id?: number | null
          requested_by?: string | null
          since_alter_id?: number
          source_company?: string | null
          started_at?: string | null
          status?: string
          sync_mode?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_master_sync_runs_bridge_id_fkey"
            columns: ["bridge_id"]
            isOneToOne: false
            referencedRelation: "tally_bridges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_master_sync_runs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_master_sync_staging: {
        Row: {
          company_id: string
          created_at: string
          master_type: string
          record: NonNullable<Json>
          record_name: string
          sync_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          master_type: string
          record: NonNullable<Json>
          record_name: string
          sync_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          master_type?: string
          record?: NonNullable<Json>
          record_name?: string
          sync_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_master_sync_staging_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_master_sync_staging_sync_id_fkey"
            columns: ["sync_id"]
            isOneToOne: false
            referencedRelation: "tally_master_sync_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_purchase_sync_diagnostics: {
        Row: {
          attempt_number: number
          bridge_active_company: string | null
          bridge_id: string | null
          bridge_name: string | null
          bridge_version: string | null
          company_id: string
          completed_at: string | null
          connection_status: string
          created_at: string
          failure_reason: string | null
          http_status: number | null
          id: string
          import_results: Json | null
          purchase_id: string
          queue_id: string
          raw_response: string | null
          request_format: string
          request_payload: string | null
          request_started_at: string | null
          requested_at: string
          response_received_at: string | null
          response_truncated: boolean
          status: string
          tally_host: string
          tally_port: number
          target_company: string | null
          updated_at: string
          voucher_number: string | null
        }
        ComputedFields: never
        Insert: {
          attempt_number: number
          bridge_active_company?: string | null
          bridge_id?: string | null
          bridge_name?: string | null
          bridge_version?: string | null
          company_id: string
          completed_at?: string | null
          connection_status?: string
          created_at?: string
          failure_reason?: string | null
          http_status?: number | null
          id?: string
          import_results?: Json | null
          purchase_id: string
          queue_id: string
          raw_response?: string | null
          request_format: string
          request_payload?: string | null
          request_started_at?: string | null
          requested_at?: string
          response_received_at?: string | null
          response_truncated?: boolean
          status?: string
          tally_host?: string
          tally_port?: number
          target_company?: string | null
          updated_at?: string
          voucher_number?: string | null
        }
        Update: {
          attempt_number?: number
          bridge_active_company?: string | null
          bridge_id?: string | null
          bridge_name?: string | null
          bridge_version?: string | null
          company_id?: string
          completed_at?: string | null
          connection_status?: string
          created_at?: string
          failure_reason?: string | null
          http_status?: number | null
          id?: string
          import_results?: Json | null
          purchase_id?: string
          queue_id?: string
          raw_response?: string | null
          request_format?: string
          request_payload?: string | null
          request_started_at?: string | null
          requested_at?: string
          response_received_at?: string | null
          response_truncated?: boolean
          status?: string
          tally_host?: string
          tally_port?: number
          target_company?: string | null
          updated_at?: string
          voucher_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tally_purchase_sync_diagnostics_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_purchase_sync_diagnostics_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_settings: {
        Row: {
          bridge_last_seen_at: string | null
          company_id: string
          connection_mode: string
          created_at: string
          last_sync_at: string | null
          master_full_sync_at: string | null
          master_last_alter_id: number
          master_last_sync_at: string | null
          port: number
          tally_companies: NonNullable<Json>
          tally_company_name: string | null
          tally_version: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bridge_last_seen_at?: string | null
          company_id: string
          connection_mode?: string
          created_at?: string
          last_sync_at?: string | null
          master_full_sync_at?: string | null
          master_last_alter_id?: number
          master_last_sync_at?: string | null
          port?: number
          tally_companies?: NonNullable<Json>
          tally_company_name?: string | null
          tally_version?: string | null
          updated_at?: string
        }
        Update: {
          bridge_last_seen_at?: string | null
          company_id?: string
          connection_mode?: string
          created_at?: string
          last_sync_at?: string | null
          master_full_sync_at?: string | null
          master_last_alter_id?: number
          master_last_sync_at?: string | null
          port?: number
          tally_companies?: NonNullable<Json>
          tally_company_name?: string | null
          tally_version?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_stock_groups: {
        Row: {
          alter_id: number | null
          company_id: string
          created_at: string
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          name: string
          parent_group: string | null
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          company_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          company_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name?: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_stock_groups_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_stock_items: {
        Row: {
          alter_id: number | null
          base_unit: string | null
          company_id: string
          created_at: string
          description: string | null
          gst_rate: number | null
          hsn_code: string | null
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          name: string
          parent_group: string | null
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          base_unit?: string | null
          company_id: string
          created_at?: string
          description?: string | null
          gst_rate?: number | null
          hsn_code?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          base_unit?: string | null
          company_id?: string
          created_at?: string
          description?: string | null
          gst_rate?: number | null
          hsn_code?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          name?: string
          parent_group?: string | null
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_stock_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_sync_queue: {
        Row: {
          attempts: number
          bridge_id: string | null
          company_id: string
          created_at: string
          id: string
          idempotency_key: string
          last_error: string | null
          locked_at: string | null
          purchase_id: string
          status: string
          synced_at: string | null
          tally_response: Json | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          bridge_id?: string | null
          company_id: string
          created_at?: string
          id?: string
          idempotency_key: string
          last_error?: string | null
          locked_at?: string | null
          purchase_id: string
          status?: string
          synced_at?: string | null
          tally_response?: Json | null
          updated_at?: string
        }
        Update: {
          attempts?: number
          bridge_id?: string | null
          company_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          last_error?: string | null
          locked_at?: string | null
          purchase_id?: string
          status?: string
          synced_at?: string | null
          tally_response?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_sync_queue_bridge_id_fkey"
            columns: ["bridge_id"]
            isOneToOne: false
            referencedRelation: "tally_bridges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_sync_queue_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tally_sync_queue_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: true
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      tally_units: {
        Row: {
          alter_id: number | null
          company_id: string
          created_at: string
          decimal_places: number
          formal_name: string | null
          id: string
          is_active: boolean
          last_seen_sync_id: string | null
          symbol: string
          synced_at: string | null
          tally_guid: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alter_id?: number | null
          company_id: string
          created_at?: string
          decimal_places?: number
          formal_name?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          symbol: string
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Update: {
          alter_id?: number | null
          company_id?: string
          created_at?: string
          decimal_places?: number
          formal_name?: string | null
          id?: string
          is_active?: boolean
          last_seen_sync_id?: string | null
          symbol?: string
          synced_at?: string | null
          tally_guid?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tally_units_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          company_id: string
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      can_write: { Args: { _company: string }; Returns: boolean }
      cancel_purchase: { Args: { _purchase: string }; Returns: Json }
      confirm_purchase: {
        Args: { _allow_duplicate?: boolean; _purchase: string }
        Returns: Json
      }
      create_company_for_user: {
        Args: {
          _address: string
          _business_name: string
          _financial_year: string
          _full_name: string
          _gstin: string
          _name: string
          _state: string
          _state_code: string
        }
        Returns: string
      }
      current_company_id: { Args: Record<PropertyKey, never>; Returns: string }
      fail_tally_master_sync: {
        Args: {
          _company: string
          _master_type: string
          _message: string
          _sync_id: string
        }
        Returns: boolean
      }
      finalize_tally_master_sync: {
        Args: { _company: string; _max_alter_id: number; _sync_id: string }
        Returns: undefined
      }
      has_company_role: {
        Args: {
          _company: string
          _roles: Database["public"]["Enums"]["app_role"][]
        }
        Returns: boolean
      }
      reset_tally_master_sync: {
        Args: {
          _company: string
          _since_alter_id: number
          _sync_id: string
          _sync_mode: string
        }
        Returns: boolean
      }
      resolve_tally_sync_master: {
        Args: { _purchase: string; _resolution: Json }
        Returns: boolean
      }
      stage_tally_master_batch: {
        Args: {
          _company: string
          _master_type: string
          _rows: Json
          _sync_id: string
        }
        Returns: Json
      }
      switch_tally_master_company: {
        Args: { _company_id: string; _company_name: string; _user_id: string }
        Returns: boolean
      }
      upsert_tally_master_batch: {
        Args: {
          _company: string
          _master_type: string
          _rows: Json
          _sync_id: string
        }
        Returns: number
      }
    }
    Enums: {
      app_role: "SUPER_ADMIN" | "ADMIN" | "ACCOUNTANT" | "STAFF" | "VIEWER"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["SUPER_ADMIN", "ADMIN", "ACCOUNTANT", "STAFF", "VIEWER"],
    },
  },
} as const
