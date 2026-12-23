package edu.henau.bigdata.hbase;

import org.apache.hadoop.conf.Configuration;
import org.apache.hadoop.hbase.HBaseConfiguration;
import org.apache.hadoop.hbase.TableName;
import org.apache.hadoop.hbase.client.Admin;
import org.apache.hadoop.hbase.client.BufferedMutator;
import org.apache.hadoop.hbase.client.Connection;
import org.apache.hadoop.hbase.client.ConnectionFactory;
import org.apache.hadoop.hbase.client.Put;
import org.apache.hadoop.hbase.util.Bytes;

import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * 将 Hive ADS 导出的统一 TSV 装载到 HBase。
 *
 * 输入列：metric_type, dim1, dim2, period, orders, qty, gross, discount, sales, aov
 * RowKey：metric_type|dim1|dim2|period
 * 列族 m：orders, qty, gross, discount, sales, aov
 * 列族 i：updated_at
 */
public final class AdsToHBase {
    private static final TableName TABLE = TableName.valueOf("ads_sales_metrics");
    private static final byte[] METRICS = Bytes.toBytes("m");
    private static final byte[] INFO = Bytes.toBytes("i");
    private static final String[] QUALIFIERS = {"orders", "qty", "gross", "discount", "sales", "aov"};
    private static final int FIELD_COUNT = 10;

    private AdsToHBase() {
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 1 || args.length > 2) {
            System.err.println("Usage: AdsToHBase <ads-export-local-dir> [zookeeper-quorum]");
            System.exit(2);
        }
        Path inputDir = Paths.get(args[0]);
        if (!Files.isDirectory(inputDir)) {
            throw new IllegalArgumentException("Not a directory: " + inputDir);
        }

        Configuration conf = HBaseConfiguration.create();
        conf.set("hbase.zookeeper.quorum", args.length == 2 ? args[1] : "hadoop1");
        conf.set("hbase.zookeeper.property.clientPort", "2181");
        conf.set("zookeeper.znode.parent", "/hbase");
        String updatedAt = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"));
        long loadedRows = 0L;
        long metricCells = 0L;

        try (Connection connection = ConnectionFactory.createConnection(conf);
             Admin admin = connection.getAdmin()) {
            if (!admin.tableExists(TABLE)) {
                throw new IllegalStateException("Table not found: " + TABLE + ". Run hbase/01_create_ads_table.hbase first.");
            }
            List<Path> files = inputFiles(inputDir);
            if (files.isEmpty()) {
                throw new IllegalStateException("No Hive export part files in " + inputDir);
            }
            try (BufferedMutator mutator = connection.getBufferedMutator(TABLE)) {
                for (Path file : files) {
                    try (BufferedReader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                        String line;
                        long lineNo = 0L;
                        while ((line = reader.readLine()) != null) {
                            lineNo++;
                            if (line.trim().isEmpty()) {
                                continue;
                            }
                            String[] fields = line.split("\t", -1);
                            if (fields.length != FIELD_COUNT) {
                                throw new IOException(file + ":" + lineNo + " expected " + FIELD_COUNT + " columns, got " + fields.length);
                            }
                            String rowKey = fields[0] + "|" + fields[1] + "|" + fields[2] + "|" + fields[3];
                            Put put = new Put(Bytes.toBytes(rowKey));
                            for (int i = 0; i < QUALIFIERS.length; i++) {
                                String value = fields[4 + i].trim();
                                if (value.isEmpty()) {
                                    throw new IOException("Empty metric " + QUALIFIERS[i] + " at " + file + ":" + lineNo);
                                }
                                put.addColumn(METRICS, Bytes.toBytes(QUALIFIERS[i]), Bytes.toBytes(value));
                                metricCells++;
                            }
                            put.addColumn(INFO, Bytes.toBytes("updated_at"), Bytes.toBytes(updatedAt));
                            mutator.mutate(put);
                            loadedRows++;
                            if (loadedRows <= 3) {
                                System.out.println("RowKey sample: " + rowKey);
                            }
                        }
                    }
                }
            }
        }
        System.out.println("Loaded ADS rows into HBase table " + TABLE + ": " + loadedRows);
        System.out.println("Metric cells written: " + metricCells + "; info updated_at=" + updatedAt);
        if (loadedRows == 0L) {
            throw new IllegalStateException("No rows were loaded");
        }
    }

    private static List<Path> inputFiles(Path inputDir) throws IOException {
        List<Path> files = new ArrayList<>();
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(inputDir)) {
            for (Path path : stream) {
                String name = path.getFileName().toString();
                if (Files.isRegularFile(path) && !name.startsWith("_") && !name.startsWith(".") && !name.endsWith(".crc")) {
                    files.add(path);
                }
            }
        }
        files.sort(Comparator.comparing(Path::toString));
        return files;
    }
}
