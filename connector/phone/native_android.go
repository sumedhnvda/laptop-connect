package main

/*
#include <stdlib.h>
*/
import "C"
import (
	"embed"
	"encoding/json"
	"io/fs"
	"net"
	"net/netip"
	"os"
	"sync"
	"tailscale.com/net/netmon"
)

//go:embed all:web
var assets embed.FS
var startOnce sync.Once
var address string
var networks struct {
	sync.RWMutex
	data []netmon.Interface
}

//export UpdateNetwork
func UpdateNetwork(raw *C.char) {
	var data []struct {
		Name       string
		Index, Mtu int
		Addresses  []string
	}
	if json.Unmarshal([]byte(C.GoString(raw)), &data) != nil {
		return
	}
	list := []netmon.Interface{}
	for _, i := range data {
		it := netmon.Interface{Interface: &net.Interface{Index: i.Index, Name: i.Name, MTU: i.Mtu, Flags: net.FlagUp | net.FlagRunning}, AltAddrs: []net.Addr{}}
		for _, s := range i.Addresses {
			if ip, e := netip.ParsePrefix(s); e == nil {
				it.AltAddrs = append(it.AltAddrs, &net.IPNet{IP: ip.Addr().AsSlice(), Mask: net.CIDRMask(ip.Bits(), ip.Addr().BitLen())})
			}
		}
		list = append(list, it)
	}
	networks.Lock()
	networks.data = list
	networks.Unlock()
	if len(list) > 0 {
		netmon.UpdateLastKnownDefaultRouteInterface(list[0].Name)
	} else {
		netmon.UpdateLastKnownDefaultRouteInterface("")
	}
	if mon := activeMonitor.Load(); mon != nil {
		mon.InjectEvent()
	}
}

//export StartClient
func StartClient(raw *C.char) *C.char {
	startOnce.Do(func() {
		netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
			networks.RLock()
			defer networks.RUnlock()
			return networks.data, nil
		})
		dir := C.GoString(raw)
		os.Setenv("HOME", dir)
		os.Setenv("TMPDIR", dir)
		os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")
		web, _ := fs.Sub(assets, "web")
		address = launch(dir, web)
	})
	return C.CString(address)
}
