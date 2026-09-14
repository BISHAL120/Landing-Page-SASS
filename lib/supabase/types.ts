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
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      auth_attempts: {
        Row: {
          attempts: number
          key_hash: string
          window_started_at: string
        }
        Insert: {
          attempts?: number
          key_hash: string
          window_started_at?: string
        }
        Update: {
          attempts?: number
          key_hash?: string
          window_started_at?: string
        }
        Relationships: []
      }
      conversion_deliveries: {
        Row: {
          attempts: number
          conversion_event_id: string
          created_at: string
          delivered_at: string | null
          id: string
          last_error: string | null
          next_attempt_at: string
          provider: Database["public"]["Enums"]["conversion_provider"]
          provider_response: Json | null
          status: Database["public"]["Enums"]["conversion_delivery_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          attempts?: number
          conversion_event_id: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          next_attempt_at?: string
          provider?: Database["public"]["Enums"]["conversion_provider"]
          provider_response?: Json | null
          status?: Database["public"]["Enums"]["conversion_delivery_status"]
          store_id: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempts?: number
          conversion_event_id?: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          next_attempt_at?: string
          provider?: Database["public"]["Enums"]["conversion_provider"]
          provider_response?: Json | null
          status?: Database["public"]["Enums"]["conversion_delivery_status"]
          store_id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversion_deliveries_conversion_event_id_fkey"
            columns: ["conversion_event_id"]
            isOneToOne: false
            referencedRelation: "conversion_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversion_deliveries_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversion_deliveries_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      conversion_events: {
        Row: {
          consent: Json
          created_at: string
          currency: string | null
          event_id: string
          event_source_url: string | null
          id: string
          name: Database["public"]["Enums"]["conversion_event_name"]
          occurred_at: string
          order_id: string | null
          received_at: string
          source: Database["public"]["Enums"]["conversion_event_source"]
          store_id: string
          value_minor: number | null
          workspace_id: string
        }
        Insert: {
          consent?: Json
          created_at?: string
          currency?: string | null
          event_id: string
          event_source_url?: string | null
          id?: string
          name: Database["public"]["Enums"]["conversion_event_name"]
          occurred_at: string
          order_id?: string | null
          received_at?: string
          source: Database["public"]["Enums"]["conversion_event_source"]
          store_id: string
          value_minor?: number | null
          workspace_id: string
        }
        Update: {
          consent?: Json
          created_at?: string
          currency?: string | null
          event_id?: string
          event_source_url?: string | null
          id?: string
          name?: Database["public"]["Enums"]["conversion_event_name"]
          occurred_at?: string
          order_id?: string | null
          received_at?: string
          source?: Database["public"]["Enums"]["conversion_event_source"]
          store_id?: string
          value_minor?: number | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversion_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversion_events_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversion_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          created_at: string
          email: string
          email_normalized: string | null
          id: string
          name: string | null
          notes: string | null
          phone: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          email: string
          email_normalized?: string | null
          id?: string
          name?: string | null
          notes?: string | null
          phone?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          email?: string
          email_normalized?: string | null
          id?: string
          name?: string | null
          notes?: string | null
          phone?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customers_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      domain_operations: {
        Row: {
          attempts: number
          created_at: string
          domain_id: string
          id: string
          kind: string
          last_error: string | null
          next_attempt_at: string
          provider_reference: string | null
          reason: string | null
          requested_by: string | null
          state: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          domain_id: string
          id?: string
          kind: string
          last_error?: string | null
          next_attempt_at?: string
          provider_reference?: string | null
          reason?: string | null
          requested_by?: string | null
          state?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempts?: number
          created_at?: string
          domain_id?: string
          id?: string
          kind?: string
          last_error?: string | null
          next_attempt_at?: string
          provider_reference?: string | null
          reason?: string | null
          requested_by?: string | null
          state?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "domain_operations_domain_id_fkey"
            columns: ["domain_id"]
            isOneToOne: false
            referencedRelation: "domains"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "domain_operations_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "domain_operations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      domains: {
        Row: {
          activated_at: string | null
          certificate_status: string
          created_at: string
          hostname: string
          id: string
          is_canonical: boolean
          last_checked_at: string | null
          last_error: string | null
          provider_reference: string | null
          status: Database["public"]["Enums"]["domain_status"]
          store_id: string
          type: Database["public"]["Enums"]["domain_type"]
          updated_at: string
          verification_token: string | null
          verified_at: string | null
          workspace_id: string
        }
        Insert: {
          activated_at?: string | null
          certificate_status?: string
          created_at?: string
          hostname: string
          id?: string
          is_canonical?: boolean
          last_checked_at?: string | null
          last_error?: string | null
          provider_reference?: string | null
          status?: Database["public"]["Enums"]["domain_status"]
          store_id: string
          type: Database["public"]["Enums"]["domain_type"]
          updated_at?: string
          verification_token?: string | null
          verified_at?: string | null
          workspace_id: string
        }
        Update: {
          activated_at?: string | null
          certificate_status?: string
          created_at?: string
          hostname?: string
          id?: string
          is_canonical?: boolean
          last_checked_at?: string | null
          last_error?: string | null
          provider_reference?: string | null
          status?: Database["public"]["Enums"]["domain_status"]
          store_id?: string
          type?: Database["public"]["Enums"]["domain_type"]
          updated_at?: string
          verification_token?: string | null
          verified_at?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "domains_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "domains_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      entitlement_grants: {
        Row: {
          created_at: string
          ends_at: string | null
          feature_key: string
          id: string
          issued_by: string | null
          reason: string
          revoked_at: string | null
          starts_at: string
          value: Json
          workspace_id: string
        }
        Insert: {
          created_at?: string
          ends_at?: string | null
          feature_key: string
          id?: string
          issued_by?: string | null
          reason: string
          revoked_at?: string | null
          starts_at?: string
          value: Json
          workspace_id: string
        }
        Update: {
          created_at?: string
          ends_at?: string | null
          feature_key?: string
          id?: string
          issued_by?: string | null
          reason?: string
          revoked_at?: string | null
          starts_at?: string
          value?: Json
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "entitlement_grants_feature_key_fkey"
            columns: ["feature_key"]
            isOneToOne: false
            referencedRelation: "feature_definitions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "entitlement_grants_issued_by_fkey"
            columns: ["issued_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "entitlement_grants_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_definitions: {
        Row: {
          created_at: string
          description: string | null
          enforcement: Database["public"]["Enums"]["enforcement_behavior"]
          is_metered: boolean
          key: string
          name: string
          unit: string | null
          updated_at: string
          value_type: Database["public"]["Enums"]["feature_value_type"]
        }
        Insert: {
          created_at?: string
          description?: string | null
          enforcement?: Database["public"]["Enums"]["enforcement_behavior"]
          is_metered?: boolean
          key: string
          name: string
          unit?: string | null
          updated_at?: string
          value_type: Database["public"]["Enums"]["feature_value_type"]
        }
        Update: {
          created_at?: string
          description?: string | null
          enforcement?: Database["public"]["Enums"]["enforcement_behavior"]
          is_metered?: boolean
          key?: string
          name?: string
          unit?: string | null
          updated_at?: string
          value_type?: Database["public"]["Enums"]["feature_value_type"]
        }
        Relationships: []
      }
      marketplace_items: {
        Row: {
          category: string
          created_at: string
          description: string | null
          id: string
          lifecycle: Database["public"]["Enums"]["marketplace_lifecycle"]
          name: string
          slug: string
          sort_order: number
          tags: string[]
          updated_at: string
        }
        Insert: {
          category: string
          created_at?: string
          description?: string | null
          id?: string
          lifecycle?: Database["public"]["Enums"]["marketplace_lifecycle"]
          name: string
          slug: string
          sort_order?: number
          tags?: string[]
          updated_at?: string
        }
        Update: {
          category?: string
          created_at?: string
          description?: string | null
          id?: string
          lifecycle?: Database["public"]["Enums"]["marketplace_lifecycle"]
          name?: string
          slug?: string
          sort_order?: number
          tags?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      marketplace_prices: {
        Row: {
          active: boolean
          active_from: string
          active_to: string | null
          amount_minor: number
          created_at: string
          currency: string
          entitlement_type: Database["public"]["Enums"]["marketplace_entitlement_type"]
          id: string
          variant_id: string
        }
        Insert: {
          active?: boolean
          active_from?: string
          active_to?: string | null
          amount_minor?: number
          created_at?: string
          currency?: string
          entitlement_type: Database["public"]["Enums"]["marketplace_entitlement_type"]
          id?: string
          variant_id: string
        }
        Update: {
          active?: boolean
          active_from?: string
          active_to?: string | null
          amount_minor?: number
          created_at?: string
          currency?: string
          entitlement_type?: Database["public"]["Enums"]["marketplace_entitlement_type"]
          id?: string
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_prices_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_purchases: {
        Row: {
          amount_minor: number
          created_at: string
          currency: string
          id: string
          price_id: string | null
          purchased_at: string | null
          reason: string | null
          reference: string | null
          status: Database["public"]["Enums"]["marketplace_purchase_status"]
          updated_at: string
          variant_id: string
          workspace_id: string
        }
        Insert: {
          amount_minor?: number
          created_at?: string
          currency?: string
          id?: string
          price_id?: string | null
          purchased_at?: string | null
          reason?: string | null
          reference?: string | null
          status?: Database["public"]["Enums"]["marketplace_purchase_status"]
          updated_at?: string
          variant_id: string
          workspace_id: string
        }
        Update: {
          amount_minor?: number
          created_at?: string
          currency?: string
          id?: string
          price_id?: string | null
          purchased_at?: string | null
          reason?: string | null
          reference?: string | null
          status?: Database["public"]["Enums"]["marketplace_purchase_status"]
          updated_at?: string
          variant_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_purchases_price_id_fkey"
            columns: ["price_id"]
            isOneToOne: false
            referencedRelation: "marketplace_prices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_purchases_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_variants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_purchases_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_variants: {
        Row: {
          component: string
          created_at: string
          id: string
          item_id: string
          lifecycle: Database["public"]["Enums"]["marketplace_lifecycle"]
          registry_key: string | null
          replaced_by_variant_id: string | null
          updated_at: string
          variant: string
          version: number
        }
        Insert: {
          component: string
          created_at?: string
          id?: string
          item_id: string
          lifecycle?: Database["public"]["Enums"]["marketplace_lifecycle"]
          registry_key?: string | null
          replaced_by_variant_id?: string | null
          updated_at?: string
          variant: string
          version: number
        }
        Update: {
          component?: string
          created_at?: string
          id?: string
          item_id?: string
          lifecycle?: Database["public"]["Enums"]["marketplace_lifecycle"]
          registry_key?: string | null
          replaced_by_variant_id?: string | null
          updated_at?: string
          variant?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_variants_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "marketplace_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_variants_replaced_by_variant_id_fkey"
            columns: ["replaced_by_variant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_items: {
        Row: {
          created_at: string
          currency: string
          id: string
          line_total_minor: number
          order_id: string
          product_id: string | null
          quantity: number
          store_id: string
          title: string
          unit_price_minor: number
          variant_id: string | null
          variant_label: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          currency: string
          id?: string
          line_total_minor: number
          order_id: string
          product_id?: string | null
          quantity: number
          store_id: string
          title: string
          unit_price_minor: number
          variant_id?: string | null
          variant_label?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          currency?: string
          id?: string
          line_total_minor?: number
          order_id?: string
          product_id?: string | null
          quantity?: number
          store_id?: string
          title?: string
          unit_price_minor?: number
          variant_id?: string | null
          variant_label?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "product_variants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      order_refunds: {
        Row: {
          amount_minor: number
          completed_at: string | null
          created_at: string
          currency: string
          id: string
          last_error: string | null
          order_id: string
          payment_attempt_id: string | null
          previous_order_status: Database["public"]["Enums"]["order_status"]
          provider_key: string
          provider_reference: string | null
          provider_refund_id: string | null
          provider_transaction_id: string | null
          reason: string
          refund_reference: string
          requested_by: string | null
          status: Database["public"]["Enums"]["refund_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          amount_minor: number
          completed_at?: string | null
          created_at?: string
          currency: string
          id?: string
          last_error?: string | null
          order_id: string
          payment_attempt_id?: string | null
          previous_order_status: Database["public"]["Enums"]["order_status"]
          provider_key: string
          provider_reference?: string | null
          provider_refund_id?: string | null
          provider_transaction_id?: string | null
          reason: string
          refund_reference: string
          requested_by?: string | null
          status?: Database["public"]["Enums"]["refund_status"]
          store_id: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          amount_minor?: number
          completed_at?: string | null
          created_at?: string
          currency?: string
          id?: string
          last_error?: string | null
          order_id?: string
          payment_attempt_id?: string | null
          previous_order_status?: Database["public"]["Enums"]["order_status"]
          provider_key?: string
          provider_reference?: string | null
          provider_refund_id?: string | null
          provider_transaction_id?: string | null
          reason?: string
          refund_reference?: string
          requested_by?: string | null
          status?: Database["public"]["Enums"]["refund_status"]
          store_id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_refunds_payment_attempt_id_fkey"
            columns: ["payment_attempt_id"]
            isOneToOne: false
            referencedRelation: "payment_attempts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_refunds_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_refunds_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_refunds_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      order_status_history: {
        Row: {
          changed_by: string | null
          created_at: string
          from_status: Database["public"]["Enums"]["order_status"] | null
          id: string
          order_id: string
          reason: string | null
          to_status: Database["public"]["Enums"]["order_status"]
          workspace_id: string
        }
        Insert: {
          changed_by?: string | null
          created_at?: string
          from_status?: Database["public"]["Enums"]["order_status"] | null
          id?: string
          order_id: string
          reason?: string | null
          to_status: Database["public"]["Enums"]["order_status"]
          workspace_id: string
        }
        Update: {
          changed_by?: string | null
          created_at?: string
          from_status?: Database["public"]["Enums"]["order_status"] | null
          id?: string
          order_id?: string
          reason?: string | null
          to_status?: Database["public"]["Enums"]["order_status"]
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_status_history_changed_by_fkey"
            columns: ["changed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_status_history_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_status_history_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          cancelled_at: string | null
          consent: Json
          created_at: string
          currency: string
          customer_email: string
          customer_id: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          failed_at: string | null
          id: string
          idempotency_key: string
          order_sequence: number | null
          paid_at: string | null
          period_start: string | null
          public_id: string
          status: Database["public"]["Enums"]["order_status"]
          store_id: string
          subtotal_minor: number
          total_minor: number
          updated_at: string
          usage_reservation_id: string | null
          workspace_id: string
        }
        Insert: {
          cancelled_at?: string | null
          consent?: Json
          created_at?: string
          currency: string
          customer_email: string
          customer_id?: string | null
          customer_name?: string | null
          customer_notes?: string | null
          customer_phone?: string | null
          failed_at?: string | null
          id?: string
          idempotency_key: string
          order_sequence?: number | null
          paid_at?: string | null
          period_start?: string | null
          public_id?: string
          status?: Database["public"]["Enums"]["order_status"]
          store_id: string
          subtotal_minor: number
          total_minor: number
          updated_at?: string
          usage_reservation_id?: string | null
          workspace_id: string
        }
        Update: {
          cancelled_at?: string | null
          consent?: Json
          created_at?: string
          currency?: string
          customer_email?: string
          customer_id?: string | null
          customer_name?: string | null
          customer_notes?: string | null
          customer_phone?: string | null
          failed_at?: string | null
          id?: string
          idempotency_key?: string
          order_sequence?: number | null
          paid_at?: string | null
          period_start?: string | null
          public_id?: string
          status?: Database["public"]["Enums"]["order_status"]
          store_id?: string
          subtotal_minor?: number
          total_minor?: number
          updated_at?: string
          usage_reservation_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_usage_reservation_id_fkey"
            columns: ["usage_reservation_id"]
            isOneToOne: false
            referencedRelation: "usage_reservations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      page_drafts: {
        Row: {
          created_at: string
          document: Json
          id: string
          page_id: string
          revision: number
          schema_version: number
          store_id: string
          updated_at: string
          updated_by: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          document?: Json
          id?: string
          page_id: string
          revision?: number
          schema_version?: number
          store_id: string
          updated_at?: string
          updated_by?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          document?: Json
          id?: string
          page_id?: string
          revision?: number
          schema_version?: number
          store_id?: string
          updated_at?: string
          updated_by?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "page_drafts_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: true
            referencedRelation: "pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_drafts_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_drafts_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_drafts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      page_revisions: {
        Row: {
          content_hash: string
          created_at: string
          created_by: string | null
          document: Json
          id: string
          page_id: string
          schema_version: number
          source_draft_revision: number | null
          store_id: string
          workspace_id: string
        }
        Insert: {
          content_hash: string
          created_at?: string
          created_by?: string | null
          document: Json
          id?: string
          page_id: string
          schema_version: number
          source_draft_revision?: number | null
          store_id: string
          workspace_id: string
        }
        Update: {
          content_hash?: string
          created_at?: string
          created_by?: string | null
          document?: Json
          id?: string
          page_id?: string
          schema_version?: number
          source_draft_revision?: number | null
          store_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "page_revisions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_revisions_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_revisions_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_revisions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      pages: {
        Row: {
          created_at: string
          current_publication_id: string | null
          id: string
          key: string
          store_id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          current_publication_id?: string | null
          id?: string
          key?: string
          store_id: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          current_publication_id?: string | null
          id?: string
          key?: string
          store_id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pages_current_publication_fk"
            columns: ["current_publication_id"]
            isOneToOne: false
            referencedRelation: "publications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pages_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pages_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_attempts: {
        Row: {
          amount_minor: number
          cancel_url: string | null
          completed_at: string | null
          created_at: string
          currency: string
          expires_at: string | null
          id: string
          idempotency_key: string
          order_id: string
          provider_key: string
          provider_metadata: Json
          provider_reference: string | null
          provider_transaction_id: string | null
          return_url: string | null
          status: Database["public"]["Enums"]["payment_attempt_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          amount_minor: number
          cancel_url?: string | null
          completed_at?: string | null
          created_at?: string
          currency: string
          expires_at?: string | null
          id?: string
          idempotency_key: string
          order_id: string
          provider_key: string
          provider_metadata?: Json
          provider_reference?: string | null
          provider_transaction_id?: string | null
          return_url?: string | null
          status?: Database["public"]["Enums"]["payment_attempt_status"]
          store_id: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          amount_minor?: number
          cancel_url?: string | null
          completed_at?: string | null
          created_at?: string
          currency?: string
          expires_at?: string | null
          id?: string
          idempotency_key?: string
          order_id?: string
          provider_key?: string
          provider_metadata?: Json
          provider_reference?: string | null
          provider_transaction_id?: string | null
          return_url?: string | null
          status?: Database["public"]["Enums"]["payment_attempt_status"]
          store_id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_attempts_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_attempts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_events: {
        Row: {
          event_type: string | null
          id: string
          order_id: string | null
          payload: Json
          payment_attempt_id: string | null
          processed_at: string | null
          provider_event_id: string
          provider_key: string
          received_at: string
          rejection_reason: string | null
          workspace_id: string
        }
        Insert: {
          event_type?: string | null
          id?: string
          order_id?: string | null
          payload?: Json
          payment_attempt_id?: string | null
          processed_at?: string | null
          provider_event_id: string
          provider_key: string
          received_at?: string
          rejection_reason?: string | null
          workspace_id: string
        }
        Update: {
          event_type?: string | null
          id?: string
          order_id?: string | null
          payload?: Json
          payment_attempt_id?: string | null
          processed_at?: string | null
          provider_event_id?: string
          provider_key?: string
          received_at?: string
          rejection_reason?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_events_payment_attempt_id_fkey"
            columns: ["payment_attempt_id"]
            isOneToOne: false
            referencedRelation: "payment_attempts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      plan_entitlements: {
        Row: {
          created_at: string
          feature_key: string
          id: string
          plan_version_id: string
          value: Json
        }
        Insert: {
          created_at?: string
          feature_key: string
          id?: string
          plan_version_id: string
          value: Json
        }
        Update: {
          created_at?: string
          feature_key?: string
          id?: string
          plan_version_id?: string
          value?: Json
        }
        Relationships: [
          {
            foreignKeyName: "plan_entitlements_feature_key_fkey"
            columns: ["feature_key"]
            isOneToOne: false
            referencedRelation: "feature_definitions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "plan_entitlements_plan_version_id_fkey"
            columns: ["plan_version_id"]
            isOneToOne: false
            referencedRelation: "plan_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      plan_prices: {
        Row: {
          active: boolean
          amount_minor: number
          country: string | null
          created_at: string
          currency: string
          id: string
          interval: Database["public"]["Enums"]["plan_interval"]
          plan_version_id: string
        }
        Insert: {
          active?: boolean
          amount_minor: number
          country?: string | null
          created_at?: string
          currency?: string
          id?: string
          interval: Database["public"]["Enums"]["plan_interval"]
          plan_version_id: string
        }
        Update: {
          active?: boolean
          amount_minor?: number
          country?: string | null
          created_at?: string
          currency?: string
          id?: string
          interval?: Database["public"]["Enums"]["plan_interval"]
          plan_version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "plan_prices_plan_version_id_fkey"
            columns: ["plan_version_id"]
            isOneToOne: false
            referencedRelation: "plan_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      plan_versions: {
        Row: {
          created_at: string
          effective_from: string | null
          effective_to: string | null
          id: string
          lifecycle: Database["public"]["Enums"]["plan_lifecycle"]
          plan_id: string
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          id?: string
          lifecycle?: Database["public"]["Enums"]["plan_lifecycle"]
          plan_id: string
          updated_at?: string
          version: number
        }
        Update: {
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          id?: string
          lifecycle?: Database["public"]["Enums"]["plan_lifecycle"]
          plan_id?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "plan_versions_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      plans: {
        Row: {
          created_at: string
          description: string | null
          id: string
          key: string
          lifecycle: Database["public"]["Enums"]["plan_lifecycle"]
          name: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          key: string
          lifecycle?: Database["public"]["Enums"]["plan_lifecycle"]
          name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          key?: string
          lifecycle?: Database["public"]["Enums"]["plan_lifecycle"]
          name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      platform_admins: {
        Row: {
          created_at: string
          email: string
          granted_by: string | null
          note: string | null
          revoked_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          email: string
          granted_by?: string | null
          note?: string | null
          revoked_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          email?: string
          granted_by?: string | null
          note?: string | null
          revoked_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_admins_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_admins_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_alerts: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          component: string
          detail: string
          id: string
          last_seen_at: string
          opened_at: string
          resolved_at: string | null
          severity: string
          status: string
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          component: string
          detail: string
          id?: string
          last_seen_at?: string
          opened_at?: string
          resolved_at?: string | null
          severity: string
          status?: string
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          component?: string
          detail?: string
          id?: string
          last_seen_at?: string
          opened_at?: string
          resolved_at?: string | null
          severity?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_alerts_acknowledged_by_fkey"
            columns: ["acknowledged_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_audit_log: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          created_at: string
          details: Json
          id: string
          target_id: string | null
          target_type: string | null
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          target_id?: string | null
          target_type?: string | null
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          target_id?: string | null
          target_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "platform_audit_log_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_payment_attempts: {
        Row: {
          amount_minor: number
          cancel_url: string | null
          completed_at: string | null
          context: Database["public"]["Enums"]["platform_payment_context"]
          created_at: string
          currency: string
          expires_at: string | null
          id: string
          idempotency_key: string
          invoice_id: string | null
          provider_key: string
          provider_metadata: Json
          provider_reference: string | null
          provider_transaction_id: string | null
          purchase_id: string | null
          return_url: string | null
          status: Database["public"]["Enums"]["payment_attempt_status"]
          updated_at: string
          workspace_id: string
        }
        Insert: {
          amount_minor: number
          cancel_url?: string | null
          completed_at?: string | null
          context: Database["public"]["Enums"]["platform_payment_context"]
          created_at?: string
          currency: string
          expires_at?: string | null
          id?: string
          idempotency_key: string
          invoice_id?: string | null
          provider_key: string
          provider_metadata?: Json
          provider_reference?: string | null
          provider_transaction_id?: string | null
          purchase_id?: string | null
          return_url?: string | null
          status?: Database["public"]["Enums"]["payment_attempt_status"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          amount_minor?: number
          cancel_url?: string | null
          completed_at?: string | null
          context?: Database["public"]["Enums"]["platform_payment_context"]
          created_at?: string
          currency?: string
          expires_at?: string | null
          id?: string
          idempotency_key?: string
          invoice_id?: string | null
          provider_key?: string
          provider_metadata?: Json
          provider_reference?: string | null
          provider_transaction_id?: string | null
          purchase_id?: string | null
          return_url?: string | null
          status?: Database["public"]["Enums"]["payment_attempt_status"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_payment_attempts_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "subscription_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_payment_attempts_purchase_fk"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "marketplace_purchases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_payment_attempts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_payment_events: {
        Row: {
          attempt_id: string | null
          event_type: string | null
          id: string
          payload: Json
          processed_at: string | null
          provider_event_id: string
          provider_key: string
          received_at: string
          rejection_reason: string | null
          workspace_id: string
        }
        Insert: {
          attempt_id?: string | null
          event_type?: string | null
          id?: string
          payload?: Json
          processed_at?: string | null
          provider_event_id: string
          provider_key: string
          received_at?: string
          rejection_reason?: string | null
          workspace_id: string
        }
        Update: {
          attempt_id?: string | null
          event_type?: string | null
          id?: string
          payload?: Json
          processed_at?: string | null
          provider_event_id?: string
          provider_key?: string
          received_at?: string
          rejection_reason?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_payment_events_attempt_id_fkey"
            columns: ["attempt_id"]
            isOneToOne: false
            referencedRelation: "platform_payment_attempts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_payment_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      product_addons: {
        Row: {
          created_at: string
          description: string | null
          id: string
          is_active: boolean
          is_optional: boolean
          max_quantity: number
          name: string
          position: number
          price_minor: number
          product_id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean
          is_optional?: boolean
          max_quantity?: number
          name: string
          position?: number
          price_minor?: number
          product_id: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean
          is_optional?: boolean
          max_quantity?: number
          name?: string
          position?: number
          price_minor?: number
          product_id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_addons_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_addons_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      product_images: {
        Row: {
          alt_text: string | null
          byte_size: number
          created_at: string
          id: string
          is_primary: boolean
          position: number
          product_id: string
          storage_path: string
          workspace_id: string
        }
        Insert: {
          alt_text?: string | null
          byte_size?: number
          created_at?: string
          id?: string
          is_primary?: boolean
          position?: number
          product_id: string
          storage_path: string
          workspace_id: string
        }
        Update: {
          alt_text?: string | null
          byte_size?: number
          created_at?: string
          id?: string
          is_primary?: boolean
          position?: number
          product_id?: string
          storage_path?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_images_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_images_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      product_variants: {
        Row: {
          compare_at_price_minor: number | null
          created_at: string
          id: string
          is_active: boolean
          name: string
          position: number
          price_minor: number
          product_id: string
          sku: string | null
          stock_quantity: number
          updated_at: string
          workspace_id: string
        }
        Insert: {
          compare_at_price_minor?: number | null
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          position?: number
          price_minor: number
          product_id: string
          sku?: string | null
          stock_quantity?: number
          updated_at?: string
          workspace_id: string
        }
        Update: {
          compare_at_price_minor?: number | null
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          position?: number
          price_minor?: number
          product_id?: string
          sku?: string | null
          stock_quantity?: number
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_variants_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_variants_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          allow_backorder: boolean
          availability: Database["public"]["Enums"]["product_availability"]
          compare_at_price_minor: number | null
          cost_per_item_minor: number | null
          created_at: string
          currency: string
          description: string | null
          id: string
          low_stock_threshold: number | null
          meta_description: string | null
          meta_title: string | null
          price_minor: number
          requires_shipping: boolean
          sku: string | null
          stock_quantity: number
          store_id: string
          summary: string | null
          taxable: boolean
          title: string
          track_inventory: boolean
          updated_at: string
          updated_by: string | null
          weight_grams: number | null
          workspace_id: string
        }
        Insert: {
          allow_backorder?: boolean
          availability?: Database["public"]["Enums"]["product_availability"]
          compare_at_price_minor?: number | null
          cost_per_item_minor?: number | null
          created_at?: string
          currency?: string
          description?: string | null
          id?: string
          low_stock_threshold?: number | null
          meta_description?: string | null
          meta_title?: string | null
          price_minor?: number
          requires_shipping?: boolean
          sku?: string | null
          stock_quantity?: number
          store_id: string
          summary?: string | null
          taxable?: boolean
          title: string
          track_inventory?: boolean
          updated_at?: string
          updated_by?: string | null
          weight_grams?: number | null
          workspace_id: string
        }
        Update: {
          allow_backorder?: boolean
          availability?: Database["public"]["Enums"]["product_availability"]
          compare_at_price_minor?: number | null
          cost_per_item_minor?: number | null
          created_at?: string
          currency?: string
          description?: string | null
          id?: string
          low_stock_threshold?: number | null
          meta_description?: string | null
          meta_title?: string | null
          price_minor?: number
          requires_shipping?: boolean
          sku?: string | null
          stock_quantity?: number
          store_id?: string
          summary?: string | null
          taxable?: boolean
          title?: string
          track_inventory?: boolean
          updated_at?: string
          updated_by?: string | null
          weight_grams?: number | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: true
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string
          full_name: string | null
          id: string
          status: Database["public"]["Enums"]["profile_status"]
          suspended_at: string | null
          suspended_reason: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email: string
          full_name?: string | null
          id: string
          status?: Database["public"]["Enums"]["profile_status"]
          suspended_at?: string | null
          suspended_reason?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string | null
          id?: string
          status?: Database["public"]["Enums"]["profile_status"]
          suspended_at?: string | null
          suspended_reason?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      publications: {
        Row: {
          id: string
          kind: Database["public"]["Enums"]["publication_kind"]
          page_id: string
          published_at: string
          published_by: string | null
          retired_at: string | null
          revision_id: string
          sequence: number
          store_id: string
          workspace_id: string
        }
        Insert: {
          id?: string
          kind?: Database["public"]["Enums"]["publication_kind"]
          page_id: string
          published_at?: string
          published_by?: string | null
          retired_at?: string | null
          revision_id: string
          sequence: number
          store_id: string
          workspace_id: string
        }
        Update: {
          id?: string
          kind?: Database["public"]["Enums"]["publication_kind"]
          page_id?: string
          published_at?: string
          published_by?: string | null
          retired_at?: string | null
          revision_id?: string
          sequence?: number
          store_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "publications_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_published_by_fkey"
            columns: ["published_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_revision_id_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "page_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      report_checkpoints: {
        Row: {
          last_day: string | null
          last_run_at: string | null
          name: string
          note: string | null
          updated_at: string
        }
        Insert: {
          last_day?: string | null
          last_run_at?: string | null
          name: string
          note?: string | null
          updated_at?: string
        }
        Update: {
          last_day?: string | null
          last_run_at?: string | null
          name?: string
          note?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      report_payment_provider_daily: {
        Row: {
          amount_by_currency: Json
          attempts: number
          day: string
          expired: number
          failed: number
          provider_key: string
          rebuilt_at: string
          succeeded: number
        }
        Insert: {
          amount_by_currency?: Json
          attempts?: number
          day: string
          expired?: number
          failed?: number
          provider_key: string
          rebuilt_at?: string
          succeeded?: number
        }
        Update: {
          amount_by_currency?: Json
          attempts?: number
          day?: string
          expired?: number
          failed?: number
          provider_key?: string
          rebuilt_at?: string
          succeeded?: number
        }
        Relationships: []
      }
      report_store_daily: {
        Row: {
          add_to_cart: number
          checkout_starts: number
          day: string
          page_views: number
          paid_orders: number
          product_views: number
          rebuilt_at: string
          refunded_orders: number
          revenue_by_currency: Json
          store_id: string
          visitors: number
          workspace_id: string
        }
        Insert: {
          add_to_cart?: number
          checkout_starts?: number
          day: string
          page_views?: number
          paid_orders?: number
          product_views?: number
          rebuilt_at?: string
          refunded_orders?: number
          revenue_by_currency?: Json
          store_id: string
          visitors?: number
          workspace_id: string
        }
        Update: {
          add_to_cart?: number
          checkout_starts?: number
          day?: string
          page_views?: number
          paid_orders?: number
          product_views?: number
          rebuilt_at?: string
          refunded_orders?: number
          revenue_by_currency?: Json
          store_id?: string
          visitors?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "report_store_daily_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "report_store_daily_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      report_workspace_daily: {
        Row: {
          add_to_cart: number
          checkout_starts: number
          day: string
          page_views: number
          paid_orders: number
          product_views: number
          rebuilt_at: string
          refunded_orders: number
          revenue_by_currency: Json
          visitors: number
          workspace_id: string
        }
        Insert: {
          add_to_cart?: number
          checkout_starts?: number
          day: string
          page_views?: number
          paid_orders?: number
          product_views?: number
          rebuilt_at?: string
          refunded_orders?: number
          revenue_by_currency?: Json
          visitors?: number
          workspace_id: string
        }
        Update: {
          add_to_cart?: number
          checkout_starts?: number
          day?: string
          page_views?: number
          paid_orders?: number
          product_views?: number
          rebuilt_at?: string
          refunded_orders?: number
          revenue_by_currency?: Json
          visitors?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "report_workspace_daily_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      section_installations: {
        Row: {
          id: string
          installed_at: string
          installed_by: string | null
          removed_at: string | null
          store_id: string
          variant_id: string
          workspace_id: string
        }
        Insert: {
          id?: string
          installed_at?: string
          installed_by?: string | null
          removed_at?: string | null
          store_id: string
          variant_id: string
          workspace_id: string
        }
        Update: {
          id?: string
          installed_at?: string
          installed_by?: string | null
          removed_at?: string | null
          store_id?: string
          variant_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "section_installations_installed_by_fkey"
            columns: ["installed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "section_installations_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "section_installations_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_variants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "section_installations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      store_conversion_integrations: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          last_verification_error: string | null
          last_verification_status: string | null
          last_verified_at: string | null
          pixel_id: string | null
          provider: Database["public"]["Enums"]["conversion_provider"]
          store_id: string
          test_event_code: string | null
          token_ciphertext: string | null
          token_hint: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          last_verification_error?: string | null
          last_verification_status?: string | null
          last_verified_at?: string | null
          pixel_id?: string | null
          provider?: Database["public"]["Enums"]["conversion_provider"]
          store_id: string
          test_event_code?: string | null
          token_ciphertext?: string | null
          token_hint?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          last_verification_error?: string | null
          last_verification_status?: string | null
          last_verified_at?: string | null
          pixel_id?: string | null
          provider?: Database["public"]["Enums"]["conversion_provider"]
          store_id?: string
          test_event_code?: string | null
          token_ciphertext?: string | null
          token_hint?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_conversion_integrations_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "store_conversion_integrations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      store_settings: {
        Row: {
          analytics_consent_mode: Database["public"]["Enums"]["analytics_consent_mode"]
          branding: Json
          contact_email: string | null
          created_at: string
          description: string | null
          notifications: Json
          seo_description: string | null
          seo_title: string | null
          store_id: string
          support_url: string | null
          tagline: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          analytics_consent_mode?: Database["public"]["Enums"]["analytics_consent_mode"]
          branding?: Json
          contact_email?: string | null
          created_at?: string
          description?: string | null
          notifications?: Json
          seo_description?: string | null
          seo_title?: string | null
          store_id: string
          support_url?: string | null
          tagline?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          analytics_consent_mode?: Database["public"]["Enums"]["analytics_consent_mode"]
          branding?: Json
          contact_email?: string | null
          created_at?: string
          description?: string | null
          notifications?: Json
          seo_description?: string | null
          seo_title?: string | null
          store_id?: string
          support_url?: string | null
          tagline?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_settings_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: true
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "store_settings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_events: {
        Row: {
          consent: Json
          country_code: string | null
          created_at: string
          dedup_key: string
          device_type: string | null
          event_name: Database["public"]["Enums"]["storefront_event_name"]
          id: string
          occurred_at: string
          order_id: string | null
          path: string
          product_id: string | null
          received_at: string
          referrer_category: Database["public"]["Enums"]["referrer_category"]
          referrer_host: string | null
          session_key: string | null
          store_id: string
          visitor_key: string
          workspace_id: string
        }
        Insert: {
          consent?: Json
          country_code?: string | null
          created_at?: string
          dedup_key: string
          device_type?: string | null
          event_name: Database["public"]["Enums"]["storefront_event_name"]
          id?: string
          occurred_at: string
          order_id?: string | null
          path: string
          product_id?: string | null
          received_at?: string
          referrer_category?: Database["public"]["Enums"]["referrer_category"]
          referrer_host?: string | null
          session_key?: string | null
          store_id: string
          visitor_key: string
          workspace_id: string
        }
        Update: {
          consent?: Json
          country_code?: string | null
          created_at?: string
          dedup_key?: string
          device_type?: string | null
          event_name?: Database["public"]["Enums"]["storefront_event_name"]
          id?: string
          occurred_at?: string
          order_id?: string | null
          path?: string
          product_id?: string | null
          received_at?: string
          referrer_category?: Database["public"]["Enums"]["referrer_category"]
          referrer_host?: string | null
          session_key?: string | null
          store_id?: string
          visitor_key?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "storefront_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "storefront_events_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "storefront_events_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "storefront_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      stores: {
        Row: {
          created_at: string
          created_by: string
          currency: string
          id: string
          locale: string
          name: string
          status: Database["public"]["Enums"]["store_status"]
          subdomain: string
          timezone: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by: string
          currency?: string
          id?: string
          locale?: string
          name: string
          status?: Database["public"]["Enums"]["store_status"]
          subdomain: string
          timezone?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          currency?: string
          id?: string
          locale?: string
          name?: string
          status?: Database["public"]["Enums"]["store_status"]
          subdomain?: string
          timezone?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stores_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stores_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_invoices: {
        Row: {
          created_at: string
          currency: string
          discount_minor: number
          due_at: string | null
          id: string
          issued_at: string
          notes: string | null
          number: string
          paid_at: string | null
          paid_reference: string | null
          paid_source: string | null
          period_end: string
          period_start: string
          status: Database["public"]["Enums"]["invoice_status"]
          subscription_id: string
          subtotal_minor: number
          total_minor: number
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          currency: string
          discount_minor?: number
          due_at?: string | null
          id?: string
          issued_at?: string
          notes?: string | null
          number: string
          paid_at?: string | null
          paid_reference?: string | null
          paid_source?: string | null
          period_end: string
          period_start: string
          status?: Database["public"]["Enums"]["invoice_status"]
          subscription_id: string
          subtotal_minor?: number
          total_minor?: number
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          currency?: string
          discount_minor?: number
          due_at?: string | null
          id?: string
          issued_at?: string
          notes?: string | null
          number?: string
          paid_at?: string | null
          paid_reference?: string | null
          paid_source?: string | null
          period_end?: string
          period_start?: string
          status?: Database["public"]["Enums"]["invoice_status"]
          subscription_id?: string
          subtotal_minor?: number
          total_minor?: number
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_invoices_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_invoices_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      subscriptions: {
        Row: {
          billing_interval: Database["public"]["Enums"]["plan_interval"]
          cancellation_effective_at: string | null
          cancelled_at: string | null
          created_at: string
          current_period_end: string
          current_period_start: string
          grace_ends_at: string | null
          id: string
          plan_version_id: string
          scheduled_change_at: string | null
          scheduled_interval:
            | Database["public"]["Enums"]["plan_interval"]
            | null
          scheduled_plan_version_id: string | null
          status: Database["public"]["Enums"]["subscription_status"]
          suspended_at: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          billing_interval?: Database["public"]["Enums"]["plan_interval"]
          cancellation_effective_at?: string | null
          cancelled_at?: string | null
          created_at?: string
          current_period_end: string
          current_period_start?: string
          grace_ends_at?: string | null
          id?: string
          plan_version_id: string
          scheduled_change_at?: string | null
          scheduled_interval?:
            | Database["public"]["Enums"]["plan_interval"]
            | null
          scheduled_plan_version_id?: string | null
          status?: Database["public"]["Enums"]["subscription_status"]
          suspended_at?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          billing_interval?: Database["public"]["Enums"]["plan_interval"]
          cancellation_effective_at?: string | null
          cancelled_at?: string | null
          created_at?: string
          current_period_end?: string
          current_period_start?: string
          grace_ends_at?: string | null
          id?: string
          plan_version_id?: string
          scheduled_change_at?: string | null
          scheduled_interval?:
            | Database["public"]["Enums"]["plan_interval"]
            | null
          scheduled_plan_version_id?: string | null
          status?: Database["public"]["Enums"]["subscription_status"]
          suspended_at?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_plan_version_id_fkey"
            columns: ["plan_version_id"]
            isOneToOne: false
            referencedRelation: "plan_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_databases: {
        Row: {
          created_at: string
          encrypted_connection_reference: string | null
          last_error: string | null
          last_health_at: string | null
          last_migrated_at: string | null
          last_verified_at: string | null
          provider_database_name: string | null
          provider_project_ref: string | null
          provisioning_status: Database["public"]["Enums"]["provisioning_status"]
          region: string | null
          runtime_role: string | null
          schema_version: number
          storage_mode: Database["public"]["Enums"]["storage_mode"]
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          encrypted_connection_reference?: string | null
          last_error?: string | null
          last_health_at?: string | null
          last_migrated_at?: string | null
          last_verified_at?: string | null
          provider_database_name?: string | null
          provider_project_ref?: string | null
          provisioning_status?: Database["public"]["Enums"]["provisioning_status"]
          region?: string | null
          runtime_role?: string | null
          schema_version?: number
          storage_mode?: Database["public"]["Enums"]["storage_mode"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          encrypted_connection_reference?: string | null
          last_error?: string | null
          last_health_at?: string | null
          last_migrated_at?: string | null
          last_verified_at?: string | null
          provider_database_name?: string | null
          provider_project_ref?: string | null
          provisioning_status?: Database["public"]["Enums"]["provisioning_status"]
          region?: string | null
          runtime_role?: string | null
          schema_version?: number
          storage_mode?: Database["public"]["Enums"]["storage_mode"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_databases_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_operations: {
        Row: {
          attempts: number
          completed_at: string | null
          created_at: string
          error_code: string | null
          error_detail: string | null
          id: string
          kind: Database["public"]["Enums"]["tenant_operation_kind"]
          progress: number
          reason: string
          requested_at: string
          requested_by: string | null
          started_at: string | null
          state: Database["public"]["Enums"]["tenant_operation_state"]
          step: string | null
          target_mode: Database["public"]["Enums"]["storage_mode"] | null
          target_schema_version: number | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          attempts?: number
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_detail?: string | null
          id?: string
          kind: Database["public"]["Enums"]["tenant_operation_kind"]
          progress?: number
          reason: string
          requested_at?: string
          requested_by?: string | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["tenant_operation_state"]
          step?: string | null
          target_mode?: Database["public"]["Enums"]["storage_mode"] | null
          target_schema_version?: number | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempts?: number
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_detail?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["tenant_operation_kind"]
          progress?: number
          reason?: string
          requested_at?: string
          requested_by?: string | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["tenant_operation_state"]
          step?: string | null
          target_mode?: Database["public"]["Enums"]["storage_mode"] | null
          target_schema_version?: number | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_operations_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_operations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_outbox_events: {
        Row: {
          attempts: number
          available_at: string
          created_at: string
          delivered_at: string | null
          id: string
          idempotency_key: string
          last_error: string | null
          payload: Json
          status: Database["public"]["Enums"]["outbox_event_status"]
          store_id: string | null
          topic: string
          workspace_id: string
        }
        Insert: {
          attempts?: number
          available_at?: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          idempotency_key: string
          last_error?: string | null
          payload?: Json
          status?: Database["public"]["Enums"]["outbox_event_status"]
          store_id?: string | null
          topic: string
          workspace_id: string
        }
        Update: {
          attempts?: number
          available_at?: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          idempotency_key?: string
          last_error?: string | null
          payload?: Json
          status?: Database["public"]["Enums"]["outbox_event_status"]
          store_id?: string | null
          topic?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_outbox_events_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "stores"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_outbox_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_counters: {
        Row: {
          created_at: string
          hard_limit: number | null
          id: string
          period_end: string
          period_start: string
          reserved: number
          resource_key: string
          updated_at: string
          used: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          hard_limit?: number | null
          id?: string
          period_end: string
          period_start: string
          reserved?: number
          resource_key: string
          updated_at?: string
          used?: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          hard_limit?: number | null
          id?: string
          period_end?: string
          period_start?: string
          reserved?: number
          resource_key?: string
          updated_at?: string
          used?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "usage_counters_resource_key_fkey"
            columns: ["resource_key"]
            isOneToOne: false
            referencedRelation: "feature_definitions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "usage_counters_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_periods: {
        Row: {
          closed_at: string | null
          created_at: string
          id: string
          period_end: string
          period_start: string
          workspace_id: string
        }
        Insert: {
          closed_at?: string | null
          created_at?: string
          id?: string
          period_end: string
          period_start: string
          workspace_id: string
        }
        Update: {
          closed_at?: string | null
          created_at?: string
          id?: string
          period_end?: string
          period_start?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "usage_periods_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_reservations: {
        Row: {
          amount: number
          counter_id: string
          created_at: string
          finalized_at: string | null
          id: string
          idempotency_key: string
          resource_id: string | null
          resource_key: string
          state: Database["public"]["Enums"]["reservation_state"]
          workspace_id: string
        }
        Insert: {
          amount: number
          counter_id: string
          created_at?: string
          finalized_at?: string | null
          id?: string
          idempotency_key: string
          resource_id?: string | null
          resource_key: string
          state?: Database["public"]["Enums"]["reservation_state"]
          workspace_id: string
        }
        Update: {
          amount?: number
          counter_id?: string
          created_at?: string
          finalized_at?: string | null
          id?: string
          idempotency_key?: string
          resource_id?: string | null
          resource_key?: string
          state?: Database["public"]["Enums"]["reservation_state"]
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "usage_reservations_counter_id_fkey"
            columns: ["counter_id"]
            isOneToOne: false
            referencedRelation: "usage_counters"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_reservations_resource_key_fkey"
            columns: ["resource_key"]
            isOneToOne: false
            referencedRelation: "feature_definitions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "usage_reservations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_invitations: {
        Row: {
          accepted_at: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          revoked_at: string | null
          role: Database["public"]["Enums"]["workspace_role"]
          token_hash: string
          workspace_id: string
        }
        Insert: {
          accepted_at?: string | null
          created_at?: string
          email: string
          expires_at: string
          id?: string
          invited_by: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["workspace_role"]
          token_hash: string
          workspace_id: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["workspace_role"]
          token_hash?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workspace_invitations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_library_items: {
        Row: {
          acquired_at: string
          granted_by: string | null
          id: string
          reason: string | null
          revoked_at: string | null
          source: Database["public"]["Enums"]["library_source"]
          source_id: string | null
          status: Database["public"]["Enums"]["library_status"]
          variant_id: string
          workspace_id: string
        }
        Insert: {
          acquired_at?: string
          granted_by?: string | null
          id?: string
          reason?: string | null
          revoked_at?: string | null
          source: Database["public"]["Enums"]["library_source"]
          source_id?: string | null
          status?: Database["public"]["Enums"]["library_status"]
          variant_id: string
          workspace_id: string
        }
        Update: {
          acquired_at?: string
          granted_by?: string | null
          id?: string
          reason?: string | null
          revoked_at?: string | null
          source?: Database["public"]["Enums"]["library_source"]
          source_id?: string | null
          status?: Database["public"]["Enums"]["library_status"]
          variant_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_library_items_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workspace_library_items_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_variants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workspace_library_items_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_memberships: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["workspace_role"]
          status: Database["public"]["Enums"]["membership_status"]
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          status?: Database["public"]["Enums"]["membership_status"]
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          status?: Database["public"]["Enums"]["membership_status"]
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_memberships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workspace_memberships_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          created_by: string
          id: string
          name: string
          slug: string
          status: Database["public"]["Enums"]["workspace_status"]
          suspended_at: string | null
          suspended_reason: string | null
          timezone: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id?: string
          name: string
          slug: string
          status?: Database["public"]["Enums"]["workspace_status"]
          suspended_at?: string | null
          suspended_reason?: string | null
          timezone?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          name?: string
          slug?: string
          status?: Database["public"]["Enums"]["workspace_status"]
          suspended_at?: string | null
          suspended_reason?: string | null
          timezone?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspaces_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_invitation: {
        Args: { invitation_token_hash: string }
        Returns: string
      }
      acknowledge_platform_alert: {
        Args: { p_alert_id: string; p_reason: string }
        Returns: undefined
      }
      active_plan_version_id: {
        Args: { target_workspace_id: string }
        Returns: string
      }
      add_custom_domain: {
        Args: { p_hostname: string; target_store_id: string }
        Returns: {
          domain_id: string
          hostname: string
          verification_token: string
        }[]
      }
      admin_cancel_subscription: {
        Args: { p_reason: string; p_workspace_id: string }
        Returns: undefined
      }
      admin_cancel_tenant_operation: {
        Args: { p_operation_id: string; p_reason: string }
        Returns: undefined
      }
      admin_grant_feature: {
        Args: {
          p_ends_at?: string
          p_feature_key: string
          p_reason: string
          p_value: Json
          p_workspace_id: string
        }
        Returns: string
      }
      admin_grant_marketplace_variant: {
        Args: { p_reason: string; p_variant_id: string; p_workspace_id: string }
        Returns: {
          acquired_at: string
          granted_by: string | null
          id: string
          reason: string | null
          revoked_at: string | null
          source: Database["public"]["Enums"]["library_source"]
          source_id: string | null
          status: Database["public"]["Enums"]["library_status"]
          variant_id: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "workspace_library_items"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_issue_invoice: {
        Args: { p_reason: string; p_workspace_id: string }
        Returns: string
      }
      admin_reactivate_profile: {
        Args: { p_reason: string; p_user_id: string }
        Returns: undefined
      }
      admin_reactivate_store: {
        Args: { p_reason: string; p_store_id: string }
        Returns: undefined
      }
      admin_reactivate_subscription: {
        Args: { p_period_end: string; p_reason: string; p_workspace_id: string }
        Returns: undefined
      }
      admin_reactivate_workspace: {
        Args: { p_reason: string; p_workspace_id: string }
        Returns: undefined
      }
      admin_record_manual_payment: {
        Args: {
          p_amount_minor: number
          p_invoice_id: string
          p_reason: string
          p_reference: string
        }
        Returns: undefined
      }
      admin_record_marketplace_purchase: {
        Args: {
          p_amount_minor: number
          p_currency: string
          p_reason: string
          p_reference: string
          p_variant_id: string
          p_workspace_id: string
        }
        Returns: string
      }
      admin_request_tenant_operation: {
        Args: { p_kind: string; p_reason: string; p_workspace_id: string }
        Returns: string
      }
      admin_retry_outbox_event: {
        Args: { p_event_id: string; p_reason: string }
        Returns: undefined
      }
      admin_retry_tenant_operation: {
        Args: { p_operation_id: string; p_reason: string }
        Returns: undefined
      }
      admin_revoke_feature: {
        Args: {
          p_feature_key: string
          p_reason: string
          p_workspace_id: string
        }
        Returns: undefined
      }
      admin_revoke_marketplace_variant: {
        Args: { p_reason: string; p_variant_id: string; p_workspace_id: string }
        Returns: undefined
      }
      admin_save_feature: {
        Args: {
          p_description: string
          p_is_metered?: boolean
          p_key: string
          p_name: string
          p_unit?: string
          p_value_type: string
        }
        Returns: string
      }
      admin_save_marketplace_variant: {
        Args: {
          p_amount_minor?: number
          p_currency?: string
          p_entitlement_type: string
          p_lifecycle: string
          p_variant_id: string
        }
        Returns: string
      }
      admin_save_plan: {
        Args: {
          p_apply_to_subscribers?: boolean
          p_description: string
          p_entitlements: Json
          p_name: string
          p_plan_id: string
          p_prices: Json
          p_sort_order: number
        }
        Returns: string
      }
      admin_suspend_profile: {
        Args: { p_reason: string; p_user_id: string }
        Returns: undefined
      }
      admin_suspend_store: {
        Args: { p_reason: string; p_store_id: string }
        Returns: undefined
      }
      admin_suspend_workspace: {
        Args: { p_reason: string; p_workspace_id: string }
        Returns: undefined
      }
      admin_sync_marketplace_catalog: {
        Args: { p_variants: Json }
        Returns: number
      }
      apply_domain_provisioning: {
        Args: {
          p_certificate_status: string
          p_provider_reference: string
          target_domain_id: string
        }
        Returns: undefined
      }
      apply_payment_result: {
        Args: {
          payment_provider_key: string
          provider_event_type?: string
          raw_payload?: Json
          reported_amount_minor?: number
          reported_currency?: string
          reported_event_id: string
          reported_outcome: string
          reported_reference: string
          reported_transaction_id?: string
        }
        Returns: {
          applied: boolean
          order_id: string
          order_status: Database["public"]["Enums"]["order_status"]
          rejection_reason: string
        }[]
      }
      apply_platform_payment_result: {
        Args: {
          payment_provider_key: string
          provider_event_type?: string
          raw_payload?: Json
          reported_amount_minor: number
          reported_currency: string
          reported_event_id: string
          reported_outcome: string
          reported_reference: string
          reported_transaction_id?: string
        }
        Returns: {
          applied: boolean
          invoice_id: string
          rejection_reason: string
          subscription_status: Database["public"]["Enums"]["subscription_status"]
        }[]
      }
      apply_scheduled_plan_changes: { Args: never; Returns: number }
      assert_usage_access: {
        Args: { target_workspace_id: string }
        Returns: undefined
      }
      can_install_section: {
        Args: { target_variant_id: string; target_workspace_id: string }
        Returns: {
          allowed: boolean
          reason: string
          source: string
        }[]
      }
      can_install_sections: {
        Args: { target_registry_keys: string[]; target_workspace_id: string }
        Returns: {
          allowed: boolean
          reason: string
          registry_key: string
          source: string
        }[]
      }
      can_use_feature: {
        Args: { target_feature_key: string; target_workspace_id: string }
        Returns: boolean
      }
      change_workspace_plan: {
        Args: {
          target_interval?: Database["public"]["Enums"]["plan_interval"]
          target_plan_key: string
          target_workspace_id: string
        }
        Returns: {
          amount_minor: number
          effective_at: string
          invoice_id: string
          outcome: string
          status: Database["public"]["Enums"]["subscription_status"]
        }[]
      }
      claim_conversion_deliveries: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          conversion_event_id: string
          currency: string
          delivery_id: string
          event_id: string
          event_source_url: string
          name: Database["public"]["Enums"]["conversion_event_name"]
          occurred_at: string
          order_id: string
          provider: Database["public"]["Enums"]["conversion_provider"]
          store_id: string
          value_minor: number
          workspace_id: string
        }[]
      }
      claim_domain_operations: {
        Args: { p_lease?: string; p_limit?: number }
        Returns: {
          attempts: number
          domain_id: string
          hostname: string
          kind: string
          operation_id: string
          provider_reference: string
          workspace_id: string
        }[]
      }
      claim_outbox_events: {
        Args: { p_lease?: string; p_limit?: number }
        Returns: {
          attempts: number
          available_at: string
          created_at: string
          delivered_at: string | null
          id: string
          idempotency_key: string
          last_error: string | null
          payload: Json
          status: Database["public"]["Enums"]["outbox_event_status"]
          store_id: string | null
          topic: string
          workspace_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "tenant_outbox_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      clear_auth_attempts: { Args: { p_key: string }; Returns: undefined }
      commit_usage: {
        Args: { reservation_id: string; resource_id?: string }
        Returns: undefined
      }
      consume_auth_attempt: {
        Args: { p_key: string; p_limit: number; p_window_seconds: number }
        Returns: boolean
      }
      conversion_consent_allows: {
        Args: {
          p_consent: Json
          p_mode: Database["public"]["Enums"]["analytics_consent_mode"]
        }
        Returns: boolean
      }
      conversion_delivery_max_attempts: { Args: never; Returns: number }
      conversion_integration_secret: {
        Args: { target_store_id: string }
        Returns: {
          pixel_id: string
          test_event_code: string
          token_ciphertext: string
        }[]
      }
      count_lapsed_paid_subscriptions: {
        Args: { p_grace?: string }
        Returns: number
      }
      count_withheld_orders: { Args: never; Returns: number }
      create_order: {
        Args: {
          customer_data: Json
          idempotency_key?: string
          order_quantity: number
          target_store_id: string
          target_variant_id?: string
        }
        Returns: {
          cancelled_at: string | null
          consent: Json
          created_at: string
          currency: string
          customer_email: string
          customer_id: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          failed_at: string | null
          id: string
          idempotency_key: string
          order_sequence: number | null
          paid_at: string | null
          period_start: string | null
          public_id: string
          status: Database["public"]["Enums"]["order_status"]
          store_id: string
          subtotal_minor: number
          total_minor: number
          updated_at: string
          usage_reservation_id: string | null
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "orders"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_payment_attempt: {
        Args: {
          attempt_expires_at?: string
          attempt_idempotency_key: string
          payment_cancel_url?: string
          payment_provider_key: string
          payment_return_url?: string
          target_order_id: string
        }
        Returns: {
          amount_minor: number
          cancel_url: string | null
          completed_at: string | null
          created_at: string
          currency: string
          expires_at: string | null
          id: string
          idempotency_key: string
          order_id: string
          provider_key: string
          provider_metadata: Json
          provider_reference: string | null
          provider_transaction_id: string | null
          return_url: string | null
          status: Database["public"]["Enums"]["payment_attempt_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "payment_attempts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_platform_payment_attempt: {
        Args: {
          p_idempotency_key: string
          target_cancel_url: string
          target_invoice_id: string
          target_provider_key: string
          target_return_url: string
        }
        Returns: {
          amount_minor: number
          cancel_url: string | null
          completed_at: string | null
          context: Database["public"]["Enums"]["platform_payment_context"]
          created_at: string
          currency: string
          expires_at: string | null
          id: string
          idempotency_key: string
          invoice_id: string | null
          provider_key: string
          provider_metadata: Json
          provider_reference: string | null
          provider_transaction_id: string | null
          purchase_id: string | null
          return_url: string | null
          status: Database["public"]["Enums"]["payment_attempt_status"]
          updated_at: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "platform_payment_attempts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_store: {
        Args: {
          idempotency_key?: string
          store_currency?: string
          store_locale?: string
          store_name: string
          store_subdomain: string
          store_timezone?: string
          target_workspace_id: string
        }
        Returns: {
          created_at: string
          created_by: string
          currency: string
          id: string
          locale: string
          name: string
          status: Database["public"]["Enums"]["store_status"]
          subdomain: string
          timezone: string
          updated_at: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "stores"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_subscription_invoice: {
        Args: {
          target_period_end: string
          target_period_start: string
          target_subscription_id: string
        }
        Returns: string
      }
      create_workspace: {
        Args: {
          target_interval?: Database["public"]["Enums"]["plan_interval"]
          target_plan_key?: string
          workspace_name: string
          workspace_slug: string
        }
        Returns: {
          created_at: string
          created_by: string
          id: string
          name: string
          slug: string
          status: Database["public"]["Enums"]["workspace_status"]
          suspended_at: string | null
          suspended_reason: string | null
          timezone: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "workspaces"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      decline_invitation: {
        Args: { invitation_token_hash: string }
        Returns: undefined
      }
      enforce_subscription_expiry: { Args: never; Returns: number }
      ensure_renewal_invoice: {
        Args: { target_workspace_id: string }
        Returns: string
      }
      ensure_renewal_invoices: { Args: never; Returns: number }
      ensure_usage_period: {
        Args: { target_workspace_id: string }
        Returns: string
      }
      expire_abandoned_orders: {
        Args: { p_older_than?: string }
        Returns: number
      }
      expire_dead_conversion_deliveries: { Args: never; Returns: number }
      get_entitlement: {
        Args: { target_feature_key: string; target_workspace_id: string }
        Returns: {
          granted: boolean
          source: string
          value: Json
        }[]
      }
      get_invitation: {
        Args: { invitation_token_hash: string }
        Returns: {
          email: string
          expires_at: string
          invitation_id: string
          inviter_name: string
          role: Database["public"]["Enums"]["workspace_role"]
          workspace_id: string
          workspace_name: string
          workspace_slug: string
        }[]
      }
      get_limit: {
        Args: { target_resource_key: string; target_workspace_id: string }
        Returns: number
      }
      get_reporting_freshness: {
        Args: never
        Returns: {
          last_day: string
          last_run_at: string
          name: string
          note: string
        }[]
      }
      get_store_traffic: {
        Args: {
          p_from: string
          p_to: string
          target_store_id: string
          target_workspace_id: string
        }
        Returns: {
          by_country: Json
          by_device: Json
          by_referrer: Json
          window_from: string
          window_to: string
        }[]
      }
      get_usage: {
        Args: { target_resource_key: string; target_workspace_id: string }
        Returns: {
          hard_limit: number
          period_end: string
          period_start: string
          remaining: number
          reserved: number
          used: number
        }[]
      }
      image_object_bytes: {
        Args: { object_paths: string[]; target_workspace_id: string }
        Returns: {
          bytes: number
          object_path: string
        }[]
      }
      initialize_workspace_entitlements: {
        Args: { target_plan_key?: string; target_workspace_id: string }
        Returns: string
      }
      is_order_withheld: { Args: { target_order_id: string }; Returns: boolean }
      is_platform_admin: { Args: never; Returns: boolean }
      is_workspace_member: {
        Args: {
          min_role?: Database["public"]["Enums"]["workspace_role"]
          target_workspace_id: string
        }
        Returns: boolean
      }
      limit_value_of: { Args: { raw: Json }; Returns: number }
      list_workspace_members: {
        Args: { target_workspace_id: string }
        Returns: {
          email: string
          full_name: string
          joined_at: string
          role: Database["public"]["Enums"]["workspace_role"]
          status: Database["public"]["Enums"]["membership_status"]
          user_id: string
        }[]
      }
      mark_invoice_paid: {
        Args: {
          reported_amount_minor: number
          reported_currency: string
          reported_reference: string
          reported_source: string
          target_invoice_id: string
        }
        Returns: undefined
      }
      mark_payment_attempt_pending: {
        Args: {
          attempt_metadata?: Json
          attempt_provider_reference: string
          target_attempt_id: string
        }
        Returns: {
          amount_minor: number
          cancel_url: string | null
          completed_at: string | null
          created_at: string
          currency: string
          expires_at: string | null
          id: string
          idempotency_key: string
          order_id: string
          provider_key: string
          provider_metadata: Json
          provider_reference: string | null
          provider_transaction_id: string | null
          return_url: string | null
          status: Database["public"]["Enums"]["payment_attempt_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "payment_attempts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mark_platform_payment_attempt_pending: {
        Args: {
          target_attempt_id: string
          target_provider_metadata?: Json
          target_provider_reference: string
        }
        Returns: undefined
      }
      mark_store_conversion_integration_verified: {
        Args: { p_error?: string; p_ok: boolean; target_store_id: string }
        Returns: undefined
      }
      merchant_order_limit: {
        Args: { target_workspace_id: string }
        Returns: number
      }
      order_refund_context: {
        Args: { target_order_id: string }
        Returns: {
          amount_minor: number
          currency: string
          payment_attempt_id: string
          provider_key: string
          provider_reference: string
          provider_transaction_id: string
        }[]
      }
      outbox_max_attempts: { Args: never; Returns: number }
      plan_price: {
        Args: {
          target_interval: Database["public"]["Enums"]["plan_interval"]
          target_plan_version_id: string
        }
        Returns: {
          amount_minor: number
          currency: string
        }[]
      }
      prune_conversions: { Args: { p_days?: number }; Returns: number }
      prune_reporting: {
        Args: never
        Returns: {
          events_deleted: number
          provider_days_deleted: number
          store_days_deleted: number
          workspace_days_deleted: number
        }[]
      }
      publish_page: {
        Args: {
          expected_revision: number
          target_store_id: string
          target_workspace_id: string
        }
        Returns: {
          id: string
          kind: Database["public"]["Enums"]["publication_kind"]
          page_id: string
          published_at: string
          published_by: string | null
          retired_at: string | null
          revision_id: string
          sequence: number
          store_id: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "publications"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      published_plan_version: {
        Args: { target_plan_key: string }
        Returns: string
      }
      rebuild_report_daily: {
        Args: { p_from: string; p_to: string }
        Returns: {
          provider_days: number
          store_days: number
          workspace_days: number
        }[]
      }
      reconcile_reporting: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      record_conversion_event: {
        Args: {
          p_consent?: Json
          p_currency?: string
          p_event_id: string
          p_event_source_url?: string
          p_name: Database["public"]["Enums"]["conversion_event_name"]
          p_occurred_at: string
          p_order_id?: string
          p_source: Database["public"]["Enums"]["conversion_event_source"]
          p_value_minor?: number
          target_store_id: string
        }
        Returns: string
      }
      record_custom_domain_check: {
        Args: {
          p_detail?: string
          p_verified: boolean
          target_domain_id: string
        }
        Returns: undefined
      }
      record_platform_alert: {
        Args: { p_component: string; p_detail: string; p_severity: string }
        Returns: string
      }
      record_platform_audit: {
        Args: {
          p_action: string
          p_details?: Json
          p_target_id: string
          p_target_type: string
        }
        Returns: undefined
      }
      record_storefront_events: {
        Args: { event_context: Json; events: Json; target_hostname: string }
        Returns: number
      }
      refresh_workspace_limits: {
        Args: { target_workspace_id: string }
        Returns: undefined
      }
      release_usage: { Args: { reservation_id: string }; Returns: undefined }
      remove_custom_domain: {
        Args: { p_reason: string; target_domain_id: string }
        Returns: undefined
      }
      remove_store_conversion_integration: {
        Args: { target_store_id: string }
        Returns: undefined
      }
      reporting_day: { Args: { moment: string }; Returns: string }
      reporting_referrer_category: {
        Args: { referrer_host: string }
        Returns: Database["public"]["Enums"]["referrer_category"]
      }
      reporting_safe_timestamptz: {
        Args: { fallback: string; raw: string }
        Returns: string
      }
      request_order_refund: {
        Args: {
          refund_reason: string
          requested_by?: string
          target_order_id: string
        }
        Returns: {
          amount_minor: number
          completed_at: string | null
          created_at: string
          currency: string
          id: string
          last_error: string | null
          order_id: string
          payment_attempt_id: string | null
          previous_order_status: Database["public"]["Enums"]["order_status"]
          provider_key: string
          provider_reference: string | null
          provider_refund_id: string | null
          provider_transaction_id: string | null
          reason: string
          refund_reference: string
          requested_by: string | null
          status: Database["public"]["Enums"]["refund_status"]
          store_id: string
          updated_at: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "order_refunds"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      requeue_conversion_delivery: {
        Args: { p_delivery_id: string; p_reason: string }
        Returns: undefined
      }
      reserve_usage: {
        Args: {
          amount: number
          idempotency_key: string
          p_allow_overage?: boolean
          target_resource_key: string
          target_workspace_id: string
        }
        Returns: string
      }
      resolve_platform_alert: { Args: { p_component: string }; Returns: string }
      resolve_storefront: {
        Args: { request_hostname: string }
        Returns: {
          canonical_hostname: string
          document: Json
          images: Json
          product: Json
          publication_id: string
          schema_version: number
          settings: Json
          store_currency: string
          store_id: string
          store_name: string
          store_subdomain: string
          variants: Json
          workspace_id: string
        }[]
      }
      resolve_storefront_consent: {
        Args: { request_hostname: string }
        Returns: Database["public"]["Enums"]["analytics_consent_mode"]
      }
      resolve_storefront_conversion: {
        Args: { request_hostname: string }
        Returns: {
          consent_mode: Database["public"]["Enums"]["analytics_consent_mode"]
          pixel_id: string
        }[]
      }
      rollback_page: {
        Args: {
          target_revision_id: string
          target_store_id: string
          target_workspace_id: string
        }
        Returns: {
          id: string
          kind: Database["public"]["Enums"]["publication_kind"]
          page_id: string
          published_at: string
          published_by: string | null
          retired_at: string | null
          revision_id: string
          sequence: number
          store_id: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "publications"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_page_draft: {
        Args: {
          document_schema_version?: number
          expected_revision: number
          page_document: Json
          target_store_id: string
          target_workspace_id: string
        }
        Returns: number
      }
      save_product: {
        Args: {
          addons_data?: Json
          images_data?: Json
          product_data: Json
          target_store_id: string
          target_workspace_id: string
          variants_data?: Json
        }
        Returns: string
      }
      save_store_conversion_integration: {
        Args: {
          p_enabled: boolean
          p_pixel_id: string
          p_replace_token?: boolean
          p_test_event_code: string
          p_token_ciphertext?: string
          p_token_hint?: string
          target_store_id: string
        }
        Returns: undefined
      }
      set_canonical_domain: {
        Args: { target_domain_id: string }
        Returns: undefined
      }
      set_subscription_invoice: {
        Args: {
          target_interval: Database["public"]["Enums"]["plan_interval"]
          target_period_end: string
          target_period_start: string
          target_plan_version_id: string
          target_subscription_id: string
        }
        Returns: string
      }
      settle_conversion_delivery: {
        Args: {
          p_delivered: boolean
          p_delivery_id: string
          p_error?: string
          p_response?: Json
        }
        Returns: undefined
      }
      settle_domain_operation: {
        Args: {
          p_error?: string
          p_operation_id: string
          p_provider_reference?: string
          p_state: string
        }
        Returns: undefined
      }
      settle_order_refund: {
        Args: {
          reported_error?: string
          reported_outcome?: string
          reported_refund_id?: string
          target_refund_id: string
        }
        Returns: {
          cancelled_at: string | null
          consent: Json
          created_at: string
          currency: string
          customer_email: string
          customer_id: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          failed_at: string | null
          id: string
          idempotency_key: string
          order_sequence: number | null
          paid_at: string | null
          period_start: string | null
          public_id: string
          status: Database["public"]["Enums"]["order_status"]
          store_id: string
          subtotal_minor: number
          total_minor: number
          updated_at: string
          usage_reservation_id: string | null
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "orders"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      settle_outbox_event: {
        Args: { p_delivered: boolean; p_error?: string; p_event_id: string }
        Returns: {
          attempts: number
          available_at: string
          created_at: string
          delivered_at: string | null
          id: string
          idempotency_key: string
          last_error: string | null
          payload: Json
          status: Database["public"]["Enums"]["outbox_event_status"]
          store_id: string | null
          topic: string
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "tenant_outbox_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      storage_workspace_id: { Args: { object_name: string }; Returns: string }
      store_subdomain_available: {
        Args: { candidate_subdomain: string }
        Returns: boolean
      }
      subscription_access_blocked: {
        Args: { target_workspace_id: string }
        Returns: boolean
      }
      subscription_billing_summary: {
        Args: { target_workspace_id: string }
        Returns: {
          billing_interval: Database["public"]["Enums"]["plan_interval"]
          cancels_at: string
          current_period_end: string
          next_amount_minor: number
          next_currency: string
          next_due_at: string
          next_invoice_id: string
          next_invoice_number: string
          plan_name: string
          status: Database["public"]["Enums"]["subscription_status"]
        }[]
      }
      subscription_grace_interval: { Args: never; Returns: string }
      subscription_trial_days: { Args: never; Returns: number }
      sync_section_installations: {
        Args: {
          target_new_registry_keys: string[]
          target_registry_keys: string[]
          target_store_id: string
          target_workspace_id: string
        }
        Returns: {
          allowed: boolean
          reason: string
          registry_key: string
          source: string
        }[]
      }
      unpublish_page: {
        Args: { target_store_id: string; target_workspace_id: string }
        Returns: undefined
      }
      update_order_fulfillment: {
        Args: {
          merchant_note?: string
          next_status: Database["public"]["Enums"]["order_status"]
          target_order_id: string
        }
        Returns: {
          cancelled_at: string | null
          consent: Json
          created_at: string
          currency: string
          customer_email: string
          customer_id: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          failed_at: string | null
          id: string
          idempotency_key: string
          order_sequence: number | null
          paid_at: string | null
          period_start: string | null
          public_id: string
          status: Database["public"]["Enums"]["order_status"]
          store_id: string
          subtotal_minor: number
          total_minor: number
          updated_at: string
          usage_reservation_id: string | null
          workspace_id: string
        }
        SetofOptions: {
          from: "*"
          to: "orders"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      user_workspace_limit: {
        Args: { target_user_id: string }
        Returns: number
      }
      valid_custom_hostname: { Args: { p_hostname: string }; Returns: boolean }
      void_open_subscription_invoice: {
        Args: { target_subscription_id: string }
        Returns: undefined
      }
      workspace_access_state: {
        Args: { p_slug: string }
        Returns: {
          status: string
          suspended_reason: string
          workspace_id: string
        }[]
      }
      workspace_commerce_summary: {
        Args: { target_workspace_id: string }
        Returns: {
          customers_total: number
          orders_awaiting_payment: number
          orders_paid: number
          orders_total: number
          orders_withheld: number
          revenue_by_currency: Json
        }[]
      }
      workspace_creation_allowance: {
        Args: never
        Returns: {
          can_create: boolean
          // Hand-narrowed: null means unlimited, which the generator types as a
          // plain number. Re-check after `db:types`.
          max_workspaces: number | null
          workspaces_used: number
        }[]
      }
      workspace_invoices: {
        Args: { target_workspace_id: string }
        Returns: {
          currency: string
          due_at: string
          id: string
          issued_at: string
          number: string
          paid_at: string
          period_end: string
          period_start: string
          status: Database["public"]["Enums"]["invoice_status"]
          total_minor: number
        }[]
      }
      workspace_marketplace_allowance: {
        Args: { target_workspace_id: string }
        Returns: {
          hard_limit: number
          remaining: number
          used: number
        }[]
      }
      workspace_notification_recipients: {
        Args: { target_workspace_id: string }
        Returns: {
          email: string
          full_name: string
        }[]
      }
      workspace_plan_is_paid: {
        Args: { target_workspace_id: string }
        Returns: boolean
      }
      workspace_slug_available: {
        Args: { candidate_slug: string }
        Returns: boolean
      }
      workspace_storage_bytes: {
        Args: { target_workspace_id: string }
        Returns: number
      }
      workspace_suspensions: {
        Args: never
        Returns: {
          slug: string
          suspended_reason: string
        }[]
      }
    }
    Enums: {
      analytics_consent_mode: "OPTIONAL" | "REQUIRED"
      conversion_delivery_status: "PENDING" | "DELIVERED" | "FAILED"
      conversion_event_name:
        | "PAGE_VIEW"
        | "VIEW_CONTENT"
        | "ADD_TO_CART"
        | "INITIATE_CHECKOUT"
        | "PURCHASE"
      conversion_event_source: "BROWSER" | "SERVER"
      conversion_provider: "META"
      domain_status: "PENDING" | "VERIFYING" | "ACTIVE" | "FAILED" | "REMOVED"
      domain_type: "SUBDOMAIN" | "CUSTOM"
      enforcement_behavior: "BLOCK" | "GRACE" | "OVERAGE"
      feature_value_type: "BOOLEAN" | "INTEGER" | "DECIMAL" | "ENUM"
      invoice_status: "OPEN" | "PAID" | "VOID"
      library_source: "FREE" | "PLAN" | "PURCHASE" | "GRANT"
      library_status: "ACTIVE" | "REVOKED"
      marketplace_entitlement_type: "FREE" | "PLAN" | "PURCHASE"
      marketplace_lifecycle: "DRAFT" | "PUBLISHED" | "RETIRED"
      marketplace_purchase_status: "PENDING" | "PAID" | "REFUNDED" | "VOID"
      membership_status: "ACTIVE" | "INVITED" | "SUSPENDED"
      order_status:
        | "DRAFT"
        | "PENDING_PAYMENT"
        | "PAID"
        | "PROCESSING"
        | "COMPLETED"
        | "FAILED"
        | "CANCELLED"
        | "REFUND_PENDING"
        | "REFUNDED"
      outbox_event_status:
        | "PENDING"
        | "PROCESSING"
        | "DELIVERED"
        | "FAILED"
        | "DEAD_LETTER"
      payment_attempt_status:
        | "CREATED"
        | "PENDING"
        | "SUCCEEDED"
        | "FAILED"
        | "CANCELLED"
        | "EXPIRED"
      plan_interval: "MONTHLY" | "YEARLY"
      plan_lifecycle: "DRAFT" | "PUBLISHED" | "RETIRED"
      platform_payment_context: "PLATFORM_BILLING" | "MARKETPLACE"
      product_availability: "DRAFT" | "AVAILABLE" | "SOLD_OUT" | "ARCHIVED"
      profile_status: "ACTIVE" | "SUSPENDED"
      provisioning_status:
        | "REQUESTED"
        | "PROVISIONING"
        | "MIGRATING"
        | "READY"
        | "FAILED"
      publication_kind: "PUBLISH" | "ROLLBACK"
      referrer_category:
        | "DIRECT"
        | "SEARCH"
        | "SOCIAL"
        | "ADS"
        | "EMAIL"
        | "OTHER"
      refund_status:
        | "PENDING"
        | "PROCESSING"
        | "REFUNDED"
        | "FAILED"
        | "CANCELLED"
      reservation_state: "RESERVED" | "COMMITTED" | "RELEASED"
      storage_mode: "SHARED" | "DEDICATED"
      store_status: "DRAFT" | "PUBLISHED" | "UNPUBLISHED" | "SUSPENDED"
      storefront_event_name:
        | "PAGE_VIEW"
        | "VIEW_CONTENT"
        | "ADD_TO_CART"
        | "INITIATE_CHECKOUT"
      subscription_status:
        | "TRIALING"
        | "ACTIVE"
        | "PAST_DUE"
        | "SUSPENDED"
        | "CANCELLED"
        | "EXPIRED"
      tenant_operation_kind: "PROVISION_DEDICATED" | "MIGRATE_SCHEMA"
      tenant_operation_state:
        | "REQUESTED"
        | "PROVISIONING"
        | "MIGRATING"
        | "READY"
        | "FAILED"
        | "CANCELLED"
      workspace_role: "OWNER" | "ADMIN" | "STAFF"
      workspace_status: "ACTIVE" | "SUSPENDED" | "PENDING_DELETION"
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
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      analytics_consent_mode: ["OPTIONAL", "REQUIRED"],
      conversion_delivery_status: ["PENDING", "DELIVERED", "FAILED"],
      conversion_event_name: [
        "PAGE_VIEW",
        "VIEW_CONTENT",
        "ADD_TO_CART",
        "INITIATE_CHECKOUT",
        "PURCHASE",
      ],
      conversion_event_source: ["BROWSER", "SERVER"],
      conversion_provider: ["META"],
      domain_status: ["PENDING", "VERIFYING", "ACTIVE", "FAILED", "REMOVED"],
      domain_type: ["SUBDOMAIN", "CUSTOM"],
      enforcement_behavior: ["BLOCK", "GRACE", "OVERAGE"],
      feature_value_type: ["BOOLEAN", "INTEGER", "DECIMAL", "ENUM"],
      invoice_status: ["OPEN", "PAID", "VOID"],
      library_source: ["FREE", "PLAN", "PURCHASE", "GRANT"],
      library_status: ["ACTIVE", "REVOKED"],
      marketplace_entitlement_type: ["FREE", "PLAN", "PURCHASE"],
      marketplace_lifecycle: ["DRAFT", "PUBLISHED", "RETIRED"],
      marketplace_purchase_status: ["PENDING", "PAID", "REFUNDED", "VOID"],
      membership_status: ["ACTIVE", "INVITED", "SUSPENDED"],
      order_status: [
        "DRAFT",
        "PENDING_PAYMENT",
        "PAID",
        "PROCESSING",
        "COMPLETED",
        "FAILED",
        "CANCELLED",
        "REFUND_PENDING",
        "REFUNDED",
      ],
      outbox_event_status: [
        "PENDING",
        "PROCESSING",
        "DELIVERED",
        "FAILED",
        "DEAD_LETTER",
      ],
      payment_attempt_status: [
        "CREATED",
        "PENDING",
        "SUCCEEDED",
        "FAILED",
        "CANCELLED",
        "EXPIRED",
      ],
      plan_interval: ["MONTHLY", "YEARLY"],
      plan_lifecycle: ["DRAFT", "PUBLISHED", "RETIRED"],
      platform_payment_context: ["PLATFORM_BILLING", "MARKETPLACE"],
      product_availability: ["DRAFT", "AVAILABLE", "SOLD_OUT", "ARCHIVED"],
      profile_status: ["ACTIVE", "SUSPENDED"],
      provisioning_status: [
        "REQUESTED",
        "PROVISIONING",
        "MIGRATING",
        "READY",
        "FAILED",
      ],
      publication_kind: ["PUBLISH", "ROLLBACK"],
      referrer_category: [
        "DIRECT",
        "SEARCH",
        "SOCIAL",
        "ADS",
        "EMAIL",
        "OTHER",
      ],
      refund_status: [
        "PENDING",
        "PROCESSING",
        "REFUNDED",
        "FAILED",
        "CANCELLED",
      ],
      reservation_state: ["RESERVED", "COMMITTED", "RELEASED"],
      storage_mode: ["SHARED", "DEDICATED"],
      store_status: ["DRAFT", "PUBLISHED", "UNPUBLISHED", "SUSPENDED"],
      storefront_event_name: [
        "PAGE_VIEW",
        "VIEW_CONTENT",
        "ADD_TO_CART",
        "INITIATE_CHECKOUT",
      ],
      subscription_status: [
        "TRIALING",
        "ACTIVE",
        "PAST_DUE",
        "SUSPENDED",
        "CANCELLED",
        "EXPIRED",
      ],
      tenant_operation_kind: ["PROVISION_DEDICATED", "MIGRATE_SCHEMA"],
      tenant_operation_state: [
        "REQUESTED",
        "PROVISIONING",
        "MIGRATING",
        "READY",
        "FAILED",
        "CANCELLED",
      ],
      workspace_role: ["OWNER", "ADMIN", "STAFF"],
      workspace_status: ["ACTIVE", "SUSPENDED", "PENDING_DELETION"],
    },
  },
} as const
