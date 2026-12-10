import { findMatchingSuppliers, MatchingCriteria, MatchingResult } from './scoring'
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeCoordinate, normalizeRelation } from '@/lib/matching/normalize'

export class MatchingEngine {
  /**
   * Find matching suppliers for buyer requirements
   */
  static async findSuppliers(criteria: MatchingCriteria, supabase: SupabaseClient): Promise<MatchingResult> {
    try {
      const { data: products, error } = await supabase
        .from('products')
        .select(`
          id,
          name,
          category,
          variety,
          quantity,
          unit,
          price_per_unit,
          quality_grade,
          image_url,
          min_order_quantity,
          harvest_date,
          availability_date,
          is_available,
          product_quality_assessments!left (
            product_id
          ),
          farmers!inner (
            id,
            name,
            location_lat,
            location_lng,
            rating,
            total_orders
          )
        `)
        .eq('is_available', true)
        .eq('name', criteria.product_name)
        .eq('unit', criteria.unit)
        .gt('quantity', 0)
        .order('price_per_unit', { ascending: true })

      if (error) throw error

      // Transform data for matching engine
      const suppliers = (products ?? []).flatMap(product =>
        normalizeRelation(product.farmers).map(farmer => ({
          farmer_id: farmer.id,
          farmer_name: farmer.name,
          location_lat: normalizeCoordinate(farmer.location_lat, -90, 90),
          location_lng: normalizeCoordinate(farmer.location_lng, -180, 180),
          farmer_rating: farmer.rating,
          product_id: product.id,
          product_name: product.name,
          category: product.category,
          variety: product.variety,
          available_quantity: product.quantity,
          unit: product.unit,
          price_per_unit: product.price_per_unit,
          quality_grade: product.quality_grade,
          image_url: product.image_url,
          min_order_quantity: product.min_order_quantity,
          harvest_date: product.harvest_date,
          availability_date: product.availability_date,
          is_available: product.is_available,
          quality_assessment_available:
            normalizeRelation(product.product_quality_assessments).length > 0,
        }))
      )

      // Use the scoring system to find matches
      return findMatchingSuppliers(suppliers, criteria)
    } catch (error) {
      console.error('Error in matching engine:', error)
      throw error
    }
  }

  /**
   * Get available product categories for search
   */
  static async getAvailableProducts(supabase: SupabaseClient): Promise<string[]> {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('name')
        .eq('is_available', true)
        .order('name')

      if (error) throw error

      // Get unique product names
      const uniqueProducts = Array.from(new Set(data.map(p => p.name)))
      return uniqueProducts
    } catch (error) {
      console.error('Error fetching available products:', error)
      throw error
    }
  }

  /**
   * Get product varieties for a specific product
   */
  static async getProductVarieties(productName: string, supabase: SupabaseClient): Promise<string[]> {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('variety')
        .eq('name', productName)
        .eq('is_available', true)
        .not('variety', 'is', null)

      if (error) throw error

      const uniqueVarieties = Array.from(new Set(data.map(p => p.variety)))
      return uniqueVarieties
    } catch (error) {
      console.error('Error fetching product varieties:', error)
      throw error
    }
  }

  /**
   * Get price range for a product
   */
  static async getProductPriceRange(
    productName: string,
    supabase: SupabaseClient
  ): Promise<{ min: number; max: number; avg: number }> {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('price_per_unit')
        .eq('name', productName)
        .eq('is_available', true)

      if (error) throw error

      if (data.length === 0) {
        return { min: 0, max: 0, avg: 0 }
      }

      const prices = data.map(p => p.price_per_unit)
      return {
        min: Math.min(...prices),
        max: Math.max(...prices),
        avg: prices.reduce((sum, price) => sum + price, 0) / prices.length,
      }
    } catch (error) {
      console.error('Error fetching price range:', error)
      throw error
    }
  }
}

// Demo data for testing without database
export const demoSuppliers = [
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod1',
    product_name: 'Tomatoes',
    variety: 'Roma',
    available_quantity: 500,
    unit: 'kg',
    price_per_unit: 25,
    quality_grade: 'A',
    harvest_date: '2026-09-10',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod2',
    product_name: 'Tomatoes',
    variety: 'Hybrid',
    available_quantity: 300,
    unit: 'kg',
    price_per_unit: 22,
    quality_grade: 'A',
    harvest_date: '2026-09-11',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod3',
    product_name: 'Tomatoes',
    variety: 'Cherry',
    available_quantity: 200,
    unit: 'kg',
    price_per_unit: 35,
    quality_grade: 'A',
    harvest_date: '2026-09-12',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod4',
    product_name: 'Onions',
    variety: 'Red',
    available_quantity: 400,
    unit: 'kg',
    price_per_unit: 18,
    quality_grade: 'A',
    harvest_date: '2026-09-08',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod5',
    product_name: 'Potatoes',
    variety: 'Jyoti',
    available_quantity: 600,
    unit: 'kg',
    price_per_unit: 15,
    quality_grade: 'A',
    harvest_date: '2026-09-09',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod6',
    product_name: 'Rice',
    variety: 'Basmati',
    available_quantity: 1200,
    unit: 'kg',
    price_per_unit: 55,
    quality_grade: 'A',
    harvest_date: '2026-09-05',
    availability_date: '2026-09-10',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod7',
    product_name: 'Wheat',
    variety: 'Lokwan',
    available_quantity: 2000,
    unit: 'kg',
    price_per_unit: 28,
    quality_grade: 'A',
    harvest_date: '2026-09-01',
    availability_date: '2026-09-15',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod8',
    product_name: 'Maize',
    variety: 'Hybrid',
    available_quantity: 1500,
    unit: 'kg',
    price_per_unit: 20,
    quality_grade: 'A',
    harvest_date: '2026-09-02',
    availability_date: '2026-09-12',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod9',
    product_name: 'Groundnut',
    variety: 'Bold',
    available_quantity: 800,
    unit: 'kg',
    price_per_unit: 65,
    quality_grade: 'A',
    harvest_date: '2026-09-07',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod10',
    product_name: 'Soybean',
    variety: 'JS 335',
    available_quantity: 1000,
    unit: 'kg',
    price_per_unit: 45,
    quality_grade: 'A',
    harvest_date: '2026-09-08',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod11',
    product_name: 'Carrots',
    variety: 'Orange Kuroda',
    available_quantity: 500,
    unit: 'kg',
    price_per_unit: 24,
    quality_grade: 'A',
    harvest_date: '2026-09-10',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod12',
    product_name: 'Cabbage',
    variety: 'Golden Acre',
    available_quantity: 700,
    unit: 'kg',
    price_per_unit: 14,
    quality_grade: 'A',
    harvest_date: '2026-09-11',
    availability_date: '2026-09-15',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod13',
    product_name: 'Cauliflower',
    variety: 'Snowball',
    available_quantity: 600,
    unit: 'kg',
    price_per_unit: 26,
    quality_grade: 'A',
    harvest_date: '2026-09-09',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod14',
    product_name: 'Brinjal',
    variety: 'Manjari Gota',
    available_quantity: 450,
    unit: 'kg',
    price_per_unit: 22,
    quality_grade: 'A',
    harvest_date: '2026-09-10',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod15',
    product_name: 'Cucumbers',
    variety: 'Malini',
    available_quantity: 400,
    unit: 'kg',
    price_per_unit: 18,
    quality_grade: 'A',
    harvest_date: '2026-09-11',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod16',
    product_name: 'Jowar',
    variety: 'Maldandi',
    available_quantity: 1200,
    unit: 'kg',
    price_per_unit: 32,
    quality_grade: 'A',
    harvest_date: '2026-09-03',
    availability_date: '2026-09-10',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod17',
    product_name: 'Bajra',
    variety: 'Pioneer Hybrid',
    available_quantity: 1000,
    unit: 'kg',
    price_per_unit: 25,
    quality_grade: 'A',
    harvest_date: '2026-09-04',
    availability_date: '2026-09-11',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod18',
    product_name: 'Barley',
    variety: 'RD 2035',
    available_quantity: 800,
    unit: 'kg',
    price_per_unit: 30,
    quality_grade: 'A',
    harvest_date: '2026-09-02',
    availability_date: '2026-09-09',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod19',
    product_name: 'Green Chillies',
    variety: 'G4 Hot',
    available_quantity: 350,
    unit: 'kg',
    price_per_unit: 40,
    quality_grade: 'A',
    harvest_date: '2026-09-12',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod20',
    product_name: 'Potatoes',
    variety: 'Kufri Pukhraj',
    available_quantity: 500,
    unit: 'kg',
    price_per_unit: 16,
    quality_grade: 'B',
    harvest_date: '2026-09-08',
    availability_date: '2026-09-14',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod21',
    product_name: 'Ragi',
    variety: 'GPU-28',
    available_quantity: 1000,
    unit: 'kg',
    price_per_unit: 37,
    quality_grade: 'A',
    harvest_date: '2026-09-05',
    availability_date: '2026-09-12',
    is_available: true,
  },
  {
    farmer_id: 'farmer3',
    farmer_name: 'Priya Singh',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.2,
    product_id: 'prod22',
    product_name: 'Foxtail Millet',
    variety: 'SiA 3088',
    available_quantity: 800,
    unit: 'kg',
    price_per_unit: 37,
    quality_grade: 'A',
    harvest_date: '2026-09-06',
    availability_date: '2026-09-13',
    is_available: true,
  },
  {
    farmer_id: 'farmer1',
    farmer_name: 'Ramesh Kumar',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.5,
    product_id: 'prod23',
    product_name: 'Kodo Millet',
    variety: 'TNAU 86',
    available_quantity: 1200,
    unit: 'kg',
    price_per_unit: 26,
    quality_grade: 'A',
    harvest_date: '2026-09-04',
    availability_date: '2026-09-11',
    is_available: true,
  },
  {
    farmer_id: 'farmer2',
    farmer_name: 'Suresh FPO',
    location_lat: null,
    location_lng: null,
    farmer_rating: 4.8,
    product_id: 'prod24',
    product_name: 'Little Millet',
    variety: 'CO 4 / Kutki',
    available_quantity: 900,
    unit: 'kg',
    price_per_unit: 26,
    quality_grade: 'A',
    harvest_date: '2026-09-07',
    availability_date: '2026-09-14',
    is_available: true,
  },
]
