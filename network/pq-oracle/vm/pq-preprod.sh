#!/usr/bin/env bash
# Nightcast PQ on Preprod, on the VM: see pq-vm.sh for the commands.
PQ_NET=preprod PQ_ME="$0" exec bash "$(dirname "$0")/pq-vm.sh" "$@"
