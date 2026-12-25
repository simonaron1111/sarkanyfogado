# The platform of a self-managed cluster: ingress controller, certificates and
# the PostgreSQL operator. The class cluster already has these, so there only
# the Helm chart is needed. The application itself is always deployed by Helm.
terraform {
  required_version = ">= 1.6"
  required_providers {
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.0"
    }
  }
}

variable "kubeconfig" {
  description = "Kubeconfig of the cluster to prepare. No default, so it can never hit the wrong cluster."
  type        = string
}

provider "helm" {
  kubernetes = { config_path = var.kubeconfig }
}

locals {
  platform = {
    traefik = {
      repository = "https://traefik.github.io/charts"
      chart      = "traefik"
      version    = "43.4.0"
      namespace  = "traefik"
      values = {
        ports = {
          web = { http = { redirections = { entryPoint = { to = "websecure", scheme = "https", permanent = true } } } }
        }
      }
    }
    cert-manager = {
      repository = "https://charts.jetstack.io"
      chart      = "cert-manager"
      version    = "v1.22.0"
      namespace  = "cert-manager"
      values     = { crds = { enabled = true } }
    }
    cnpg = {
      repository = "https://cloudnative-pg.github.io/charts"
      chart      = "cloudnative-pg"
      version    = "0.30.0"
      namespace  = "cnpg-system"
      values     = {}
    }
  }
}

resource "helm_release" "platform" {
  for_each = local.platform

  name             = each.key
  repository       = each.value.repository
  chart            = each.value.chart
  version          = each.value.version
  namespace        = each.value.namespace
  create_namespace = true
  timeout          = 300
  values           = [yamlencode(each.value.values)]
}

output "platform" {
  value = { for name, r in helm_release.platform : name => r.version }
}
