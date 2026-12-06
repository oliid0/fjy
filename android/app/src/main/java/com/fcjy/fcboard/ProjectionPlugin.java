package com.fcjy.fcboard;

import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiInfo;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;

@CapacitorPlugin(name = "FcboardProjection")
public class ProjectionPlugin extends Plugin {
    @PluginMethod public void network(PluginCall call) {
        try {
            List<String> addresses = NetworkPlugin.lanAddresses(getContext());
            String requested = call.getString("address", "");
            String ip = addresses.contains(requested) ? requested : addresses.isEmpty() ? "" : addresses.get(0);
            JSObject result = new JSObject().put("address", ip).put("name", "").put("transport", "");
            ConnectivityManager manager = getContext().getSystemService(ConnectivityManager.class);
            if (!ip.isEmpty() && manager != null) {
                for (Network network : manager.getAllNetworks()) {
                    LinkProperties link = manager.getLinkProperties(network);
                    NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
                    if (link == null || capabilities == null || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
                        link.getLinkAddresses().stream().noneMatch(item -> ip.equals(item.getAddress().getHostAddress()))) continue;
                    if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        result.put("transport", "wifi");
                        if (Build.VERSION.SDK_INT >= 29 && capabilities.getTransportInfo() instanceof WifiInfo) {
                            String ssid = ((WifiInfo) capabilities.getTransportInfo()).getSSID();
                            if (ssid != null && !ssid.equals("<unknown ssid>")) {
                                result.put("name", ssid.replaceAll("^\"|\"$", ""));
                            }
                        }
                    } else if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                        result.put("transport", "ethernet");
                    }
                    break;
                }
            }
            call.resolve(result);
        } catch (Exception failure) {
            call.reject("Could not read the local network", "NETWORK", failure);
        }
    }

}
