# ==============================================================================
# DukaanMitra Infrastructure as Code (IaC) — Google Cloud Platform
# Consolidated Backend Hosting: Google Cloud Run (asia-south1) + Artifact Registry
# ==============================================================================

terraform {
  required_version = ">= 1.5.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

provider "google" {
  project = var.gcp_project_id
  region  = var.gcp_region
}

variable "gcp_project_id" {
  type    = string
  default = "dukaanmitra-in"
}

variable "gcp_region" {
  type    = string
  default = "asia-south1" # Mumbai, India for ultra-low latency to Bharat MSMEs
}

variable "artifact_registry_repository" {
  type        = string
  default     = "dukaanmitra"
  description = "Google Artifact Registry Docker repository in asia-south1."
}

variable "environment" {
  type        = string
  default     = "production"
  description = "Deployment environment (staging or production)."
}

variable "core_engine_image_digest" {
  type        = string
  description = "Immutable SHA-256 digest for the core-engine image (format: sha256:<64-hex>)."
  validation {
    condition     = can(regex("^sha256:[a-f0-9]{64}$", var.core_engine_image_digest))
    error_message = "core_engine_image_digest must be an immutable sha256:<64-hex> digest."
  }
}

variable "ai_services_image_digest" {
  type        = string
  description = "Immutable SHA-256 digest for the ai-services image (format: sha256:<64-hex>)."
  validation {
    condition     = can(regex("^sha256:[a-f0-9]{64}$", var.ai_services_image_digest))
    error_message = "ai_services_image_digest must be an immutable sha256:<64-hex> digest."
  }
}

variable "whatsapp_gateway_image_digest" {
  type        = string
  description = "Immutable SHA-256 digest for the whatsapp-gateway image (format: sha256:<64-hex>)."
  validation {
    condition     = can(regex("^sha256:[a-f0-9]{64}$", var.whatsapp_gateway_image_digest))
    error_message = "whatsapp_gateway_image_digest must be an immutable sha256:<64-hex> digest."
  }
}

locals {
  registry_prefix = "${var.gcp_region}-docker.pkg.dev/${var.gcp_project_id}/${google_artifact_registry_repository.dukaanmitra.repository_id}"
}

# 1. Google Artifact Registry (Single Container Registry in asia-south1)
resource "google_artifact_registry_repository" "dukaanmitra" {
  location      = var.gcp_region
  repository_id = var.artifact_registry_repository
  description   = "Consolidated immutable container registry for DukaanMitra backend services"
  format        = "DOCKER"
}

# 2. Cloud SQL Managed PostgreSQL Instance
resource "google_sql_database_instance" "dukaanmitra_postgres" {
  name             = "dukaanmitra-prod-db"
  database_version = "POSTGRES_15"
  region           = var.gcp_region

  settings {
    tier = "db-f1-micro"
    ip_configuration {
      ipv4_enabled = false
      require_ssl  = true
    }
  }
}

# 3. Cloud Run v2 — Core Engine (Node.js / Express / Prisma)
resource "google_cloud_run_v2_service" "core_engine" {
  name     = "dukaanmitra-core-engine"
  location = var.gcp_region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    containers {
      image = "${local.registry_prefix}/core-engine@${var.core_engine_image_digest}"
      ports {
        container_port = 8080
      }
      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
      }
      env {
        name  = "NODE_ENV"
        value = var.environment
      }
      startup_probe {
        http_get {
          path = "/api/v1/health"
        }
        initial_delay_seconds = 5
        period_seconds        = 10
        failure_threshold     = 3
      }
      liveness_probe {
        http_get {
          path = "/api/v1/health"
        }
        period_seconds    = 30
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    ignore_changes = [
      traffic, # Traffic splits & zero-traffic staging/rollback promotions are managed by CI/CD
    ]
  }
}

# 4. Cloud Run v2 — FastAPI AI Services
resource "google_cloud_run_v2_service" "ai_services" {
  name     = "dukaanmitra-ai-services"
  location = var.gcp_region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    containers {
      image = "${local.registry_prefix}/ai-services@${var.ai_services_image_digest}"
      ports {
        container_port = 8000
      }
      resources {
        limits = {
          cpu    = "2"
          memory = "2Gi"
        }
      }
      env {
        name  = "DUKAANMITRA_ENV"
        value = var.environment
      }
      startup_probe {
        http_get {
          path = "/api/health"
        }
        initial_delay_seconds = 5
        period_seconds        = 10
        failure_threshold     = 3
      }
      liveness_probe {
        http_get {
          path = "/api/health"
        }
        period_seconds    = 30
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    ignore_changes = [
      traffic,
    ]
  }
}

# 5. Cloud Run v2 — OpenWA WhatsApp Gateway
# Note: Persistent WhatsApp session storage migration is out of scope for this release pipeline consolidation.
resource "google_cloud_run_v2_service" "whatsapp_gateway" {
  name     = "dukaanmitra-whatsapp-gateway"
  location = var.gcp_region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    scaling {
      min_instance_count = 1
      max_instance_count = 1
    }
    containers {
      image = "${local.registry_prefix}/whatsapp-gateway@${var.whatsapp_gateway_image_digest}"
      ports {
        container_port = 2785
      }
      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
      }
      env {
        name  = "NODE_ENV"
        value = var.environment
      }
      env {
        name  = "OPENWA_PORT"
        value = "2785"
      }
      startup_probe {
        http_get {
          path = "/health"
        }
        initial_delay_seconds = 10
        period_seconds        = 10
        failure_threshold     = 6
      }
      liveness_probe {
        http_get {
          path = "/health"
        }
        period_seconds    = 30
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    ignore_changes = [
      traffic,
    ]
  }
}

output "artifact_registry_url" {
  value = local.registry_prefix
}

output "core_engine_url" {
  value = google_cloud_run_v2_service.core_engine.uri
}

output "ai_services_url" {
  value = google_cloud_run_v2_service.ai_services.uri
}

output "whatsapp_gateway_url" {
  value = google_cloud_run_v2_service.whatsapp_gateway.uri
}
