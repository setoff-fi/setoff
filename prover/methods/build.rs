//! Builds the netting guest. By default the guest is built inside RISC Zero's pinned Docker image
//! (`risczero/risc0-guest-builder:r0.1.97.0`, risc0-build 3.0.7) with `/src` = `prover/` as the build root, so the ELF
//! and its image ID do not depend on the machine, the user or the checkout path: `prover/IMAGE_ID` is that ID and
//! `prover/reproduce-image-id.sh` rebuilds it from scratch and compares.
//!
//! `SETOFF_LOCAL_GUEST=1` builds with the local `rzup` toolchain instead (no Docker, faster). Such a build embeds
//! absolute paths of this checkout and of ~/.cargo, so its image ID differs per machine and per path, and the host's
//! `pinned_image_id_is_this_build` test fails on it; receipts are only published from the Docker build.
use std::{collections::HashMap, path::PathBuf};

use risc0_build::{DockerOptionsBuilder, GuestOptionsBuilder};

fn main() {
    println!("cargo:rerun-if-env-changed=SETOFF_LOCAL_GUEST");
    if std::env::var("SETOFF_LOCAL_GUEST").is_ok_and(|v| !v.is_empty() && v != "0") {
        risc0_build::embed_methods();
        return;
    }
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let docker = DockerOptionsBuilder::default().root_dir(root).docker_container_tag("r0.1.97.0").build().unwrap();
    let guest = GuestOptionsBuilder::default().use_docker(docker).build().unwrap();
    risc0_build::embed_methods_with_options(HashMap::from([("setoff-netting-guest", guest)]));
}
