# docker buildx bake          -> local images
# REGISTRY=... TAG=... docker buildx bake --push   -> used by CI
variable "REGISTRY" { default = "sarkanyfogado" }
variable "TAG" { default = "dev" }
variable "PLATFORMS" { default = "" }

group "default" { targets = ["service", "web"] }

target "service" {
  name = service
  matrix = { service = ["identity", "campaign", "character", "table", "journal"] }
  args = { SERVICE = service }
  tags = ["${REGISTRY}/${service}:${TAG}"]
  platforms = PLATFORMS == "" ? null : split(",", PLATFORMS)
}

target "web" {
  context = "web"
  tags = ["${REGISTRY}/web:${TAG}"]
  platforms = PLATFORMS == "" ? null : split(",", PLATFORMS)
}
